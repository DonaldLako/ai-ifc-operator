/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import { GeometryProcessor, type MeshData } from '@ifc-lite/geometry';
import { Renderer, federationRegistry, type SectionPlaneAxis } from '@ifc-lite/renderer';
import {
  readBCF,
  writeBCF,
  extractViewpointState,
  createBCFProject,
  createBCFTopic,
  createBCFComment,
  createViewpoint,
  addTopicToProject,
  addCommentToTopic,
  addViewpointToTopic,
  type BCFProject,
  type BCFTopic,
  type ViewerBounds,
  type ViewerCameraState,
} from '@ifc-lite/bcf';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { IfcQuery } from '@ifc-lite/query';
import {
  createClashEngine,
  disciplineMatrixRules,
  groupClashes,
  clashReviewKey,
  type Clash,
  type ClashGroup,
  type ClashResult,
  type ClashReviewStatus,
  type ExclusionSet,
} from '@ifc-lite/clash';
import { elementsFromStep } from '@ifc-lite/clash/step';
import { createBCFFromClashResult } from '@ifc-lite/clash/bcf';
import ChatPanel from './ChatPanel.js';
import HierarchyPanel from './HierarchyPanel.js';
import InspectorPanel from './InspectorPanel.js';
import BcfCreatePanel, { type NewTicketFields } from './BcfCreatePanel.js';
import ClashPanel from './ClashPanel.js';
import GszPanel, { type GszInventory } from './GszPanel.js';
import { BUILTIN_QUESTIONS, type GszQuestion } from './rules/questions.js';
import { GeometryIndex } from './rules/geometryIndex.js';
import { inventory as buildInventory, runChecks, runCustomRules, validateCustomRules, validateRules } from './rules/engine.js';
import { DEFAULT_RULES } from './rules/defaultRules.js';
import {
  DEFAULT_PARAMS,
  type CategoryRule,
  type CheckElement,
  type CheckParams,
  type CheckResult,
  type CustomRule,
  type Role,
} from './rules/types.js';
import FloatingPanel from './FloatingPanel.js';
import GeoPanel, { loadSavedWmsLayers, type GeoModel } from './GeoPanel.js';
import type { GeoLayer } from './geo/layers.js';
import { hullFromPositions, placementFromGeoref, type ManualGeoref } from './geo/placement.js';
import {
  extractModelGeoreference,
  computeAlignmentDeltas,
  scanHasLargeCoordinates,
  describeCoordSystem,
  parseIfcSchema,
  formatSchemaLabel,
  type ModelGeoreference,
  type SchemaInfo,
} from './georef.js';

type SectionPlaneState = {
  enabled: boolean;
  axis: SectionPlaneAxis;
  position: number;
  flipped: boolean;
};

const DEFAULT_SECTION_PLANE: SectionPlaneState = {
  enabled: false,
  axis: 'down',
  position: 50,
  flipped: false,
};

type ViewerSession = {
  renderer: Renderer;
  destroy: () => void;
};

/**
 * One loaded IFC file. Lives in a ref (not React state) because it carries
 * heavy payloads (raw bytes, a parsed query engine) that don't belong in
 * re-render-triggering state. `modelList` (state, below) is the lightweight
 * mirror the UI actually renders from.
 */
type ModelEntry = {
  modelId: string;
  fileName: string;
  bytes: Uint8Array;
  /** IFC GlobalId -> LOCAL expressId (i.e. before federation offset). */
  guidMap: Map<string, number>;
  maxExpressId: number;
  /** Set by rebuildScene() each time the model set changes. */
  offset: number;
  /** Filled in asynchronously once the background columnar parse finishes. */
  ifcQuery: IfcQuery | null;
  /** Real IfcMapConversion/ePSet/IfcSite georeferencing, scanned once at add time. */
  georef: ModelGeoreference;
  /** Declared buildingSMART schema (IFC2X3 / IFC4 / IFC4X3, ...), scanned once at add time. */
  schema: SchemaInfo;
  /** User-supplied manual position nudge (render Y-up space, meters), applied
   *  on top of any georef-derived delta. Used when a model has no real
   *  georeferencing data — the only remaining way to align it is by hand. */
  manualOffset: [number, number, number];
  /** Raw geometry coordinates look survey/projected-CRS scale rather than
   *  small local numbers — see scanHasLargeCoordinates()'s docs. */
  hasLargeCoordinates: boolean;
  /** Vom Nutzer auf der Karte gesetzte Position; hat Vorrang vor der IFC-Georeferenz. */
  manualGeo: ManualGeoref | null;
  /** Vom Nutzer gewähltes Koordinatensystem, wenn die Datei keines nennt. */
  epsgOverride: number | null;
  /** RTC-Verschiebung (IFC-Achsen, Meter) bei Modellen mit Landeskoordinaten, nach dem Laden gesetzt. */
  rtcShift: { x: number; y: number } | null;
  /** The raw columnar store behind `ifcQuery` (IfcQuery doesn't expose it) —
   *  kept for clash detection's STEP adapter, which needs direct store access
   *  for element tags/names/storeys and IFC relationship exclusions. */
  dataStore: IfcDataStore | null;
  /** Final (post-alignment, global-id) mesh batches from the last render,
   *  cached for clash detection so it doesn't need a second geometry parse. */
  cachedMeshes: MeshData[];
};

type ModelSummary = {
  modelId: string;
  fileName: string;
  visible: boolean;
  indexed: boolean;
  coordSystemLabel: string;
  /** True when this model carries real georeferencing (IfcMapConversion/
   *  ePSet) or already-real-world-scale raw coordinates — i.e. something
   *  computeAlignmentDeltas() can actually use. When false and at least one
   *  OTHER loaded model does have a signal, this model can't be auto-placed
   *  and needs manual nudge / "align by 2 points" (see the warning badge). */
  hasAlignmentSignal: boolean;
  schema: SchemaInfo;
  /** Draft values bound to the offset inputs; committed to ModelEntry (and
   *  applied to the scene) only when "Apply" is pressed. */
  offsetX: number;
  offsetY: number;
  offsetZ: number;
};

/**
 * BCF components reference elements by IFC GlobalId (a 22-char base64 GUID),
 * but the renderer selects/highlights by numeric expressId — specifically the
 * GLOBAL (federated) expressId once more than one model is loaded. We build
 * this map by scanning the raw IFC text for `#<expressId>= IFC<TYPE>('<GUID>'`
 * lines (every IfcRoot subtype), which is simple and dependency-free, then add
 * each model's federation offset in rebuildScene() to get a global lookup.
 */
function buildGuidToExpressIdMap(ifcText: string): Map<string, number> {
  const map = new Map<string, number>();
  const re = /^#(\d+)\s*=\s*IFC[A-Z0-9]+\(\s*'([0-9A-Za-z_$]{22})'/gm;
  let match: RegExpExecArray | null;
  while ((match = re.exec(ifcText))) {
    map.set(match[2], Number(match[1]));
  }
  return map;
}

/** The vertical (render Y-up) extent of a model's already-aligned geometry —
 *  used by "Snap to same base height" and "Bring ungeoreferenced models
 *  together" to compare each model's own geometry extent against the
 *  reference model's, without any real-world georef data needed. Reads
 *  `cachedMeshes`, which are already in final aligned render-space form
 *  (georef delta + manual offset baked in), so this is a cheap array scan,
 *  no re-parsing or scene queries. */
function computeMeshBounds(meshes: MeshData[]): { min: [number, number, number]; max: [number, number, number] } | null {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const mesh of meshes) {
    const positions = mesh.positions;
    for (let p = 0; p < positions.length; p += 3) {
      const x = positions[p];
      const y = positions[p + 1];
      const z = positions[p + 2];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
  }
  return Number.isFinite(minX) ? { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] } : null;
}

/** Highest express ID used anywhere in the file — needed to reserve a big
 *  enough offset range for this model in the FederationRegistry before any
 *  other model is registered on top of it. */
function scanMaxExpressId(ifcText: string): number {
  const re = /^#(\d+)=/gm;
  let max = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(ifcText))) {
    const id = Number(match[1]);
    if (id > max) max = id;
  }
  return max;
}

let modelIdCounter = 0;
function nextModelId(): string {
  modelIdCounter += 1;
  return 'model-' + modelIdCounter;
}

/**
 * Module-level singleton: guarantees the WASM geometry module is only ever
 * initialized once per page load, no matter how many times the component
 * effect fires (StrictMode double-invocation, Vite HMR remounts, etc.).
 * The WASM module isn't safe to initialize concurrently from two instances
 * (it panics with "cannot recursively acquire mutex" if you try).
 *
 * `enableInstancing: false` is required for federated (multi-model) loads —
 * the renderer's GPU-instancing fast path is primary-model only, so with it
 * on, a second federated model's repeated geometry (e.g. windows, mullions)
 * silently drops. See @ifc-lite/geometry's GeometryProcessorOptions docs.
 */
let sharedProcessorPromise: Promise<GeometryProcessor> | null = null;
function getSharedProcessor(): Promise<GeometryProcessor> {
  if (!sharedProcessorPromise) {
    sharedProcessorPromise = (async () => {
      const processor = new GeometryProcessor({ enableInstancing: false });
      await processor.init();
      return processor;
    })();
  }
  return sharedProcessorPromise;
}

function badgeClassForStatus(status?: string): string {
  const s = (status ?? '').toLowerCase();
  if (/(closed|resolved|approved|done)/.test(s)) return 'statusBadge statusBadgeResolved';
  if (/(progress|pending|review)/.test(s)) return 'statusBadge statusBadgeProgress';
  if (/(open|new|error|issue)/.test(s)) return 'statusBadge statusBadgeOpen';
  return 'statusBadge statusBadgeNeutral';
}

function setupCameraControls(
  canvas: HTMLCanvasElement,
  renderer: Renderer,
  getIdleCursor: () => string,
  onPick?: (canvasX: number, canvasY: number, additive: boolean) => void,
  onBoxPick?: (x0: number, y0: number, x1: number, y1: number, additive: boolean) => void,
): () => void {
  const camera = renderer.getCamera();
  let isDragging = false;
  let isPanning = false;
  let isBoxSelecting = false;
  let hasDragged = false;
  let lastX = 0;
  let lastY = 0;
  let startX = 0;
  let startY = 0;
  const DRAG_THRESHOLD_PX = 4;

  let boxEl: HTMLDivElement | null = null;

  const updateBoxEl = (clientX: number, clientY: number) => {
    const rect = canvas.getBoundingClientRect();
    const x0 = Math.min(startX, clientX) - rect.left;
    const y0 = Math.min(startY, clientY) - rect.top;
    const x1 = Math.max(startX, clientX) - rect.left;
    const y1 = Math.max(startY, clientY) - rect.top;
    if (!boxEl) {
      boxEl = document.createElement('div');
      boxEl.className = 'boxSelectRect';
      canvas.parentElement?.appendChild(boxEl);
    }
    boxEl.style.left = x0 + 'px';
    boxEl.style.top = y0 + 'px';
    boxEl.style.width = x1 - x0 + 'px';
    boxEl.style.height = y1 - y0 + 'px';
    return { x0, y0, x1, y1 };
  };

  const removeBoxEl = () => {
    boxEl?.remove();
    boxEl = null;
  };

  const onMouseDown = (event: MouseEvent) => {
    const isModified = event.ctrlKey || event.metaKey;
    isDragging = true;
    hasDragged = false;
    isBoxSelecting = event.button === 0 && isModified;
    isPanning = !isBoxSelecting && (event.button === 1 || event.button === 2 || event.shiftKey);
    lastX = event.clientX;
    lastY = event.clientY;
    startX = event.clientX;
    startY = event.clientY;
    const idle = getIdleCursor();
    canvas.style.cursor = isBoxSelecting ? 'crosshair' : isPanning ? 'move' : idle === 'grab' ? 'grabbing' : idle;
  };

  const onMouseMove = (event: MouseEvent) => {
    if (!isDragging) return;
    const deltaX = event.clientX - lastX;
    const deltaY = event.clientY - lastY;
    lastX = event.clientX;
    lastY = event.clientY;

    if (!hasDragged && Math.hypot(event.clientX - startX, event.clientY - startY) > DRAG_THRESHOLD_PX) {
      hasDragged = true;
    }

    if (isBoxSelecting) {
      if (hasDragged) updateBoxEl(event.clientX, event.clientY);
      return;
    }

    if (isPanning) {
      camera.pan(deltaX, deltaY);
    } else {
      camera.orbit(deltaX, deltaY);
    }
  };

  const stopDrag = (event: MouseEvent) => {
    if (isBoxSelecting && hasDragged && onBoxPick) {
      const { x0, y0, x1, y1 } = updateBoxEl(event.clientX, event.clientY);
      onBoxPick(x0, y0, x1, y1, event.ctrlKey || event.metaKey);
    }
    isDragging = false;
    isPanning = false;
    isBoxSelecting = false;
    removeBoxEl();
    canvas.style.cursor = getIdleCursor();
  };

  const onWheel = (event: WheelEvent) => {
    event.preventDefault();
    camera.zoom(event.deltaY);
  };

  const onContextMenu = (event: MouseEvent) => {
    event.preventDefault();
  };

  const onClick = (event: MouseEvent) => {
    if (hasDragged || !onPick) return;
    const rect = canvas.getBoundingClientRect();
    onPick(event.clientX - rect.left, event.clientY - rect.top, event.ctrlKey || event.metaKey);
  };

  canvas.addEventListener('mousedown', onMouseDown);
  window.addEventListener('mousemove', onMouseMove);
  window.addEventListener('mouseup', stopDrag);
  canvas.addEventListener('mouseleave', stopDrag);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  canvas.addEventListener('contextmenu', onContextMenu);
  canvas.addEventListener('click', onClick);
  canvas.style.cursor = getIdleCursor();

  return () => {
    canvas.removeEventListener('mousedown', onMouseDown);
    window.removeEventListener('mousemove', onMouseMove);
    window.removeEventListener('mouseup', stopDrag);
    canvas.removeEventListener('mouseleave', stopDrag);
    canvas.removeEventListener('wheel', onWheel);
    canvas.removeEventListener('contextmenu', onContextMenu);
    canvas.removeEventListener('click', onClick);
    removeBoxEl();
  };
}

async function createViewer(
  canvas: HTMLCanvasElement,
  getSelectedIds: () => Set<number>,
  getSectionPlane: () => SectionPlaneState,
  getHiddenIds: () => Set<number>,
  getIdleCursor: () => string,
  onPick?: (canvasX: number, canvasY: number, additive: boolean) => void,
  onBoxPick?: (x0: number, y0: number, x1: number, y1: number, additive: boolean) => void,
): Promise<ViewerSession> {
  const renderer = new Renderer(canvas);
  await renderer.init();

  const resize = () => {
    const rect = canvas.getBoundingClientRect();
    const width = Math.max(1, Math.floor(rect.width));
    const height = Math.max(1, Math.floor(rect.height));
    renderer.resize(width, height);
  };

  resize();
  window.addEventListener('resize', resize);
  // Panels opening/closing/resizing change the canvas size without a window resize.
  const resizeObserver = new ResizeObserver(() => resize());
  resizeObserver.observe(canvas);
  const cleanupControls = setupCameraControls(canvas, renderer, getIdleCursor, onPick, onBoxPick);

  let destroyed = false;
  let frameId = 0;
  const loop = () => {
    if (destroyed) return;
    const section = getSectionPlane();
    renderer.render({
      selectedIds: getSelectedIds(),
      hiddenIds: getHiddenIds(),
      sectionPlane: {
        axis: section.axis,
        position: section.position,
        enabled: section.enabled,
        flipped: section.flipped,
      },
    });
    frameId = requestAnimationFrame(loop);
  };
  loop();

  return {
    renderer,
    destroy: () => {
      destroyed = true;
      cancelAnimationFrame(frameId);
      cleanupControls();
      window.removeEventListener('resize', resize);
      resizeObserver.disconnect();
      renderer.destroy();
    },
  };
}

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const bcfInputRef = useRef<HTMLInputElement | null>(null);
  const processorRef = useRef<GeometryProcessor | null>(null);
  const viewerRef = useRef<ViewerSession | null>(null);
  const loadIdRef = useRef(0);
  const modelsRef = useRef<Map<string, ModelEntry>>(new Map());
  const guidMapRef = useRef<Map<string, number>>(new Map());
  const selectedIdsRef = useRef<Set<number>>(new Set());
  const hiddenIdsRef = useRef<Set<number>>(new Set());
  const alignModeRef = useRef<{ step: 'a' | 'b'; pointA?: { x: number; y: number; z: number } } | null>(null);
  const cursorPreferenceRef = useRef<'default' | 'grab'>('default');
  /** Lets handleCanvasPick (defined before rebuildScene in source order) call
   *  the latest rebuildScene without a forward-reference TDZ error. */
  const rebuildSceneRef = useRef<() => Promise<void>>(async () => {});
  const sectionPlaneRef = useRef<SectionPlaneState>(DEFAULT_SECTION_PLANE);

  const [status, setStatus] = useState('Initializing WebGPU viewer...');
  const [activeRibbonTab, setActiveRibbonTab] = useState<'file' | 'home' | 'view' | 'elements' | 'analyze' | 'author'>('home');
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(true);
  const [bcfProject, setBcfProject] = useState<BCFProject | null>(null);
  const [activeTopicGuid, setActiveTopicGuid] = useState<string | null>(null);
  const [isStreaming, setIsStreaming] = useState(false);
  const [isDragActive, setIsDragActive] = useState(false);
  const [sectionPlane, setSectionPlane] = useState<SectionPlaneState>(DEFAULT_SECTION_PLANE);
  // Inspector is now a fixed, always-visible dock (see the .inspectorDock
  // aside below) rather than a toggleable panel, so this only tracks Chat.
  const [rightPanelMode, setRightPanelMode] = useState<'none' | 'chat'>('chat');
  // Collapsing the Inspector hands its whole column back to the 3D view.
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [ribbonCollapsed, setRibbonCollapsed] = useState(false);
  const [selectedEntityId, setSelectedEntityId] = useState<number | null>(null);
  const [selectionSize, setSelectionSize] = useState(0);
  const [modelList, setModelList] = useState<ModelSummary[]>([]);
  const [geoOpen, setGeoOpen] = useState(false);
  const [geoLayers, setGeoLayers] = useState<GeoLayer[]>(() => loadSavedWmsLayers());
  const [geoTick, setGeoTick] = useState(0);
  const [bcfCreateOpen, setBcfCreateOpen] = useState(false);
  const [ticketSnapshot, setTicketSnapshot] = useState<string | null>(null);
  const [clashPanelOpen, setClashPanelOpen] = useState(false);
  const [clashRunning, setClashRunning] = useState(false);
  const [clashProgress, setClashProgress] = useState<{ done: number; total: number } | null>(null);
  const [clashResult, setClashResult] = useState<ClashResult | null>(null);
  const [clashGroups, setClashGroups] = useState<ClashGroup[]>([]);
  const [clashReviews, setClashReviews] = useState<Map<string, ClashReviewStatus>>(new Map());
  const [clashError, setClashError] = useState<string | null>(null);
  const [alignModeUi, setAlignModeUi] = useState<'a' | 'b' | null>(null);
  /** Which loaded model "Snap to same base height" treats as the reference
   *  everyone else is leveled against. Defaults to whichever model is first
   *  once at least one is loaded. */
  const [heightReferenceId, setHeightReferenceId] = useState<string | null>(null);
  const [snappingHeights, setSnappingHeights] = useState(false);
  const [cursorPreference, setCursorPreference] = useState<'default' | 'grab'>(() => {
    try {
      const stored = localStorage.getItem('ifc-lite-viewer:cursor-preference');
      return stored === 'grab' ? 'grab' : 'default';
    } catch {
      return 'default';
    }
  });
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
    try {
      const stored = Number(localStorage.getItem('ifc-lite-viewer:sidebar-width'));
      return stored >= 240 && stored <= 640 ? stored : 300;
    } catch {
      return 300;
    }
  });
  const sidebarResizeRef = useRef<{ startX: number; origin: number } | null>(null);

  const onSidebarResizeMove = useCallback((event: MouseEvent) => {
    const drag = sidebarResizeRef.current;
    if (!drag) return;
    const next = Math.min(640, Math.max(240, drag.origin + (event.clientX - drag.startX)));
    setSidebarWidth(next);
  }, []);

  const onSidebarResizeUp = useCallback(() => {
    sidebarResizeRef.current = null;
    window.removeEventListener('mousemove', onSidebarResizeMove);
    window.removeEventListener('mouseup', onSidebarResizeUp);
    setSidebarWidth((w) => {
      try {
        localStorage.setItem('ifc-lite-viewer:sidebar-width', String(w));
      } catch {
        // ignore storage failures
      }
      return w;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onSidebarResizeMove]);

  const onSidebarResizeMouseDown = useCallback(
    (event: ReactMouseEvent) => {
      event.preventDefault();
      sidebarResizeRef.current = { startX: event.clientX, origin: sidebarWidth };
      window.addEventListener('mousemove', onSidebarResizeMove);
      window.addEventListener('mouseup', onSidebarResizeUp);
    },
    [sidebarWidth, onSidebarResizeMove, onSidebarResizeUp],
  );

  const [inspectorWidth, setInspectorWidth] = useState(380);
  const onInspectorResizeMouseDown = useCallback(
    (event: ReactMouseEvent) => {
      event.preventDefault();
      const startX = event.clientX;
      const origin = inspectorWidth;
      const move = (e: MouseEvent) =>
        setInspectorWidth(Math.min(Math.max(200, origin + (startX - e.clientX)), 900));
      const up = () => {
        window.removeEventListener('mousemove', move);
        window.removeEventListener('mouseup', up);
      };
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
    },
    [inspectorWidth],
  );

  const [chatHeight, setChatHeight] = useState(280);
  const onChatResizeMouseDown = useCallback(
    (event: ReactMouseEvent) => {
      event.preventDefault();
      const startY = event.clientY;
      const origin = chatHeight;
      const move = (e: MouseEvent) =>
        setChatHeight(Math.min(Math.max(140, origin + (startY - e.clientY)), window.innerHeight - 260));
      const up = () => {
        window.removeEventListener('mousemove', move);
        window.removeEventListener('mouseup', up);
      };
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
    },
    [chatHeight],
  );

  const hasModel = modelList.length > 0;

  useEffect(() => {
    sectionPlaneRef.current = sectionPlane;
  }, [sectionPlane]);

  /** Idle-state cursor: crosshair while point-picking (align mode) always
   *  wins over the general preference, since precise picking needs a clear
   *  visual cue regardless of what the person prefers for orbiting. */
  const getIdleCursor = useCallback((): string => {
    if (alignModeRef.current) return 'crosshair';
    return cursorPreferenceRef.current === 'grab' ? 'grab' : 'default';
  }, []);

  useEffect(() => {
    cursorPreferenceRef.current = cursorPreference;
    try {
      localStorage.setItem('ifc-lite-viewer:cursor-preference', cursorPreference);
    } catch {
      // ignore storage failures
    }
    // Reflect the change immediately, not just on the next mouse event.
    if (canvasRef.current) canvasRef.current.style.cursor = getIdleCursor();
  }, [cursorPreference, getIdleCursor]);

  // While "align by 2 points" is active, force a crosshair cursor regardless
  // of preference — same immediate-update reasoning as above.
  useEffect(() => {
    if (canvasRef.current) canvasRef.current.style.cursor = getIdleCursor();
  }, [alignModeUi, getIdleCursor]);

  /** Recompute which global expressIds should be hidden from the current
   *  per-model visibility flags. Cheap — just unions federation id ranges,
   *  no re-streaming needed. */
  const recomputeHiddenIds = useCallback((summaries: ModelSummary[]) => {
    const hidden = new Set<number>();
    for (const summary of summaries) {
      if (summary.visible) continue;
      const range = federationRegistry.getGlobalIdRange(summary.modelId);
      if (!range) continue;
      for (let id = range.start; id < range.end; id++) hidden.add(id);
    }
    hiddenIdsRef.current = hidden;
  }, []);

  /**
   * Select an element by GLOBAL expressId: highlight it in the 3D view, open
   * the Inspector panel, and (when requested) fly the camera to frame it.
   * `additive` (Ctrl/Cmd+click) toggles it into/out of the current multi-
   * selection instead of replacing it.
   */
  const selectEntity = useCallback((globalExpressId: number, options?: { focusCamera?: boolean; additive?: boolean }) => {
    const current = selectedIdsRef.current;
    let next: Set<number>;
    let removed = false;

    if (options?.additive) {
      next = new Set(current);
      if (next.has(globalExpressId)) {
        next.delete(globalExpressId);
        removed = true;
      } else {
        next.add(globalExpressId);
      }
    } else {
      next = new Set([globalExpressId]);
    }

    selectedIdsRef.current = next;
    setSelectionSize(next.size);
    setSelectedEntityId(removed ? (next.size > 0 ? Array.from(next).pop()! : null) : globalExpressId);

    if (options?.focusCamera) {
      const viewer = viewerRef.current;
      const box = viewer?.renderer.getScene().getEntityBoundingBox(globalExpressId);
      if (viewer && box) {
        void viewer.renderer.getCamera().frameBounds(box.min, box.max);
      }
    }
  }, []);

  /** Begin "align by 2 points": click a point on the correctly-placed model,
   *  then the matching point on the model you want to move — the exact
   *  offset is computed from those two points, no guessing required. */
  const startAlignByPoints = useCallback(() => {
    alignModeRef.current = { step: 'a' };
    setAlignModeUi('a');
    setStatus('Click a reference point on the correctly-placed model.');
  }, []);

  const cancelAlignByPoints = useCallback(() => {
    alignModeRef.current = null;
    setAlignModeUi(null);
    setStatus('Alignment cancelled.');
  }, []);

  const handleCanvasPick = useCallback(
    async (canvasX: number, canvasY: number, additive: boolean) => {
      const viewer = viewerRef.current;
      if (!viewer) return;
      try {
        // alignModeRef (not React state) so this always sees the latest
        // step even though the click listener is bound once per viewer —
        // same pattern as selectedIdsRef/sectionPlaneRef elsewhere.
        const align = alignModeRef.current;

        if (align) {
          // Snap-aware raycast (vertex/edge/face) instead of the plain GPU
          // pick used for normal selection below — picking exact corners is
          // the whole point of "align by 2 points", a raw face hit isn't
          // precise enough to line two models up cleanly.
          const hit = viewer.renderer.raycastScene(canvasX, canvasY, {
            snapOptions: { snapToVertices: true, snapToEdges: true, snapToFaces: true, snapRadius: 0.5, screenSnapRadius: 25 },
          });
          if (!hit) {
            setStatus('No surface there — click directly on a visible element.');
            return;
          }
          const point = hit.snap?.position ?? hit.intersection.point;
          const pointExpressId = hit.snap?.expressId ?? hit.intersection.expressId;
          const snapKind = hit.snap ? hit.snap.type + ' snap' : 'surface point';

          if (align.step === 'a') {
            alignModeRef.current = { step: 'b', pointA: point };
            setAlignModeUi('b');
            setStatus('Reference point captured (' + snapKind + '). Now click the matching point on the model to move.');
            return;
          }

          // step 'b': figure out which model this point belongs to, and shift
          // it by exactly the vector between the two clicked points.
          const pointA = align.pointA!;
          const pointB = point;
          const location = federationRegistry.fromGlobalId(pointExpressId);
          const entry = location ? modelsRef.current.get(location.modelId) : undefined;

          alignModeRef.current = null;
          setAlignModeUi(null);

          if (!entry) {
            setStatus('Could not determine which model that point belongs to.');
            return;
          }

          const delta: [number, number, number] = [pointA.x - pointB.x, pointA.y - pointB.y, pointA.z - pointB.z];
          entry.manualOffset = [
            entry.manualOffset[0] + delta[0],
            entry.manualOffset[1] + delta[1],
            entry.manualOffset[2] + delta[2],
          ];
          setModelList((prev) =>
            prev.map((m) =>
              m.modelId === entry.modelId
                ? { ...m, offsetX: entry.manualOffset[0], offsetY: entry.manualOffset[1], offsetZ: entry.manualOffset[2] }
                : m,
            ),
          );
          setStatus('Aligning ' + entry.fileName + ' using ' + snapKind + '...');
          await rebuildSceneRef.current();
          return;
        }

        const result = await viewer.renderer.pick(canvasX, canvasY);
        if (result) {
          selectEntity(result.expressId, { additive });
        } else if (!additive) {
          // Clicked empty space with no modifier: clear the selection.
          selectedIdsRef.current = new Set();
          setSelectionSize(0);
          setSelectedEntityId(null);
        }
      } catch (error) {
        console.error('Pick failed:', error);
      }
    },
    [selectEntity],
  );

  /** Ctrl/Cmd+drag rectangle select. Additive (Ctrl/Cmd held at drag-end)
   *  adds the rectangle's contents to the current selection; otherwise it
   *  replaces the selection with just what's inside the box. */
  const handleBoxPick = useCallback(
    async (x0: number, y0: number, x1: number, y1: number, additive: boolean) => {
      const viewer = viewerRef.current;
      if (!viewer) return;
      try {
        const ids = await viewer.renderer.pickRect(x0, y0, x1, y1);
        if (ids.size === 0) return;
        const next = additive ? new Set(selectedIdsRef.current) : new Set<number>();
        for (const id of ids) next.add(id);
        selectedIdsRef.current = next;
        setSelectionSize(next.size);
        setSelectedEntityId(Array.from(next).pop() ?? null);
      } catch (error) {
        console.error('Box pick failed:', error);
      }
    },
    [],
  );

  /**
   * The core of multi-model support: rebuild the ENTIRE 3D scene from
   * whatever is currently in modelsRef. Called after every add, remove, or
   * initial load. This destroys and recreates the renderer, re-registers
   * every model with the FederationRegistry (which hands out a numeric
   * offset per model so express IDs never collide), and re-streams each
   * model's already-in-memory bytes with that offset baked into every mesh.
   *
   * Trade-off, stated plainly: this re-parses geometry for models that were
   * already loaded, so adding a 5th model briefly re-streams the first four
   * too. That's simpler and far more robust than trying to surgically patch
   * GPU buffers for a partial add/remove — correct for a starter/scaffold,
   * but not what you'd want for a huge federated set loaded over and over.
   */
  const rebuildScene = useCallback(async () => {
    if (!canvasRef.current || !processorRef.current) return;
    const loadId = ++loadIdRef.current;

    setBusy(true);
    setIsStreaming(true);
    setSelectedEntityId(null);
    selectedIdsRef.current = new Set();

    try {
      federationRegistry.clear();
      const previousViewer = viewerRef.current;
      const viewer = await createViewer(
        canvasRef.current,
        () => selectedIdsRef.current,
        () => sectionPlaneRef.current,
        () => hiddenIdsRef.current,
        getIdleCursor,
        (x, y, additive) => void handleCanvasPick(x, y, additive),
        (x0, y0, x1, y1, additive) => void handleBoxPick(x0, y0, x1, y1, additive),
      );
      if (loadId !== loadIdRef.current) {
        viewer.destroy();
        return;
      }
      previousViewer?.destroy();
      viewerRef.current = viewer;

      const renderer = viewer.renderer;
      const processor = processorRef.current;
      const entries = Array.from(modelsRef.current.values());
      const globalGuidMap = new Map<string, number>();

      // Multi-model alignment has two layers, applied together:
      //
      // 1. Shared RTC offset (float precision only, no real-world meaning):
      //    a model with large (survey-scale) coordinates gets an internal
      //    shift toward the origin for float32 precision. If two such models
      //    share the same real-world coordinate system, they need the SAME
      //    shift value to stay mutually aligned — so the first large-
      //    coordinate model computes its own shift, and every OTHER
      //    large-coordinate model reuses that exact value instead of
      //    computing its own. Small-coordinate (local engineering) models
      //    are deliberately excluded from this: forcing a large model's
      //    shift onto a small-coordinate model would push it far from the
      //    origin (this was an actual bug — small models rendered as tiny,
      //    far-away specks). They self-center independently instead, and
      //    rely on layer 2 (or manual/2-point alignment) for positioning.
      //
      // 2. Real-world alignment (actual positioning): when models declare
      //    genuine IfcMapConversion/ePSet georeferencing, use their real
      //    Eastings/Northings/Height to compute how far apart their local
      //    origins actually are in the real world, and shift accordingly.
      //    A model with NO georeferencing but survey-scale raw coordinates
      //    (e.g. a terrain/site model exported straight from GIS tooling)
      //    is used as the implicit world reference instead — see
      //    computeAlignmentDeltas()'s docs. Translation-only — it does not
      //    correct for axis-rotation differences between models.
      let sharedRtcOffset: { x: number; y: number; z: number } | undefined;
      const alignmentDeltas = computeAlignmentDeltas(
        entries.map((e) => ({
          georef: e.georef,
          hasLargeCoordinates: e.hasLargeCoordinates,
          manual: e.manualGeo,
          epsgOverride: e.epsgOverride,
        })),
      );

      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i];
        const offset = federationRegistry.registerModel(entry.modelId, entry.maxExpressId);
        entry.offset = offset;
        const georefDelta = alignmentDeltas[i];
        const [mx, my, mz] = entry.manualOffset;
        const totalDelta: [number, number, number] | null =
          georefDelta || mx !== 0 || my !== 0 || mz !== 0
            ? [(georefDelta?.[0] ?? 0) + mx, (georefDelta?.[1] ?? 0) + my, (georefDelta?.[2] ?? 0) + mz]
            : null;

        for (const [guid, localId] of entry.guidMap) {
          globalGuidMap.set(guid, localId + offset);
        }

        setStatus('Loading ' + entry.fileName + ' (' + (i + 1) + '/' + entries.length + ')...');
        entry.cachedMeshes = [];

        for await (const event of processor.processStreaming(
          entry.bytes,
          undefined,
          undefined,
          entry.hasLargeCoordinates ? sharedRtcOffset : undefined,
        )) {
          if (loadId !== loadIdRef.current) return;

          if (event.type === 'batch') {
            for (const mesh of event.meshes) {
              mesh.expressId += offset;
              if (mesh.entityIds) {
                for (let v = 0; v < mesh.entityIds.length; v++) mesh.entityIds[v] += offset;
              }
              if (totalDelta) {
                const [dx, dy, dz] = totalDelta;
                const positions = mesh.positions;
                for (let p = 0; p < positions.length; p += 3) {
                  positions[p] += dx;
                  positions[p + 1] += dy;
                  positions[p + 2] += dz;
                }
              }
            }
            renderer.addMeshes(event.meshes, true);
            // Cached for on-demand clash detection (already in final global-id,
            // aligned render-space form — no second geometry parse needed).
            entry.cachedMeshes.push(...event.meshes);
            setStatus(
              'Loading ' + entry.fileName + ' (' + (i + 1) + '/' + entries.length + ') — ' +
                event.totalSoFar + ' meshes...',
            );
          }

          if (event.type === 'complete' && entry.hasLargeCoordinates && !sharedRtcOffset) {
            sharedRtcOffset = event.coordinateInfo.wasmRtcOffset ?? event.coordinateInfo.originShift;
          }
        }
        entry.rtcShift =
          entry.hasLargeCoordinates && sharedRtcOffset ? { x: sharedRtcOffset.x, y: sharedRtcOffset.y } : null;
      }

      guidMapRef.current = globalGuidMap;
      setGeoTick((t) => t + 1);
      renderer.fitToView();
      setStatus(
        entries.length === 0
          ? 'Drop an IFC file or choose one to start rendering.'
          : entries.length + ' model(s) loaded.',
      );
    } catch (error) {
      console.error(error);
      if (loadId === loadIdRef.current) {
        setStatus(error instanceof Error ? error.message : 'Failed to load model(s).');
      }
    } finally {
      if (loadId === loadIdRef.current) {
        setBusy(false);
        setIsStreaming(false);
      }
    }
  }, [handleCanvasPick, handleBoxPick, getIdleCursor]);

  useEffect(() => {
    rebuildSceneRef.current = rebuildScene;
  }, [rebuildScene]);

  useEffect(() => {
    let cancelled = false;
    const initId = ++loadIdRef.current;

    const init = async () => {
      if (!canvasRef.current) return;
      if (!('gpu' in navigator)) {
        setStatus('WebGPU is not available in this browser. Try a recent Chromium-based browser.');
        setBusy(false);
        return;
      }

      try {
        const processor = await getSharedProcessor();
        if (cancelled || initId !== loadIdRef.current) return;
        processorRef.current = processor;
        setReady(true);
        await rebuildScene();
      } catch (error) {
        console.error(error);
        setBusy(false);
        setStatus(error instanceof Error ? error.message : 'Failed to initialize viewer.');
      }
    };

    void init();

    return () => {
      cancelled = true;
      loadIdRef.current += 1;
      viewerRef.current?.destroy();
      viewerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Add one or more IFC files as new federated models, then rebuild the scene once. */
  const addModelFiles = useCallback(
    async (files: File[]) => {
      if (!ready || busy || files.length === 0) return;

      const newSummaries: ModelSummary[] = [];

      for (const file of files) {
        const arrayBuffer = await file.arrayBuffer();
        const bytes = new Uint8Array(arrayBuffer);
        const text = new TextDecoder().decode(bytes);
        const modelId = nextModelId();
        const georef = extractModelGeoreference(text);
        const schema = parseIfcSchema(text);
        const hasLargeCoordinates = scanHasLargeCoordinates(text);

        const entry: ModelEntry = {
          modelId,
          fileName: file.name,
          bytes,
          guidMap: buildGuidToExpressIdMap(text),
          maxExpressId: scanMaxExpressId(text),
          offset: 0,
          ifcQuery: null,
          georef,
          schema,
          manualOffset: [0, 0, 0],
          hasLargeCoordinates,
          manualGeo: null,
          epsgOverride: null,
          rtcShift: null,
          dataStore: null,
          cachedMeshes: [],
        };
        modelsRef.current.set(modelId, entry);
        newSummaries.push({
          modelId,
          fileName: file.name,
          visible: true,
          indexed: false,
          coordSystemLabel: describeCoordSystem(georef, hasLargeCoordinates),
          hasAlignmentSignal: !!georef.info.mapConversion || hasLargeCoordinates,
          schema,
          offsetX: 0,
          offsetY: 0,
          offsetZ: 0,
        });

        // Index this model for Hierarchy/Inspector/AI chat (and, via the
        // retained store, clash detection) in the background — a separate
        // parse (different package) from the geometry stream, so it doesn't
        // block or slow down the 3D view.
        new IfcParser()
          .parseColumnar(arrayBuffer)
          .then((store) => {
            const liveEntry = modelsRef.current.get(modelId);
            if (!liveEntry) return; // model was removed before indexing finished
            liveEntry.ifcQuery = new IfcQuery(store);
            liveEntry.dataStore = store;
            setModelList((prev) => prev.map((m) => (m.modelId === modelId ? { ...m, indexed: true } : m)));
          })
          .catch((error) => console.error('Model indexing failed for ' + file.name + ':', error));
      }

      setModelList((prev) => [...prev, ...newSummaries]);
      setBcfProject(null);
      setActiveTopicGuid(null);

      await rebuildScene();
    },
    [busy, ready, rebuildScene],
  );

  /** Position eines Modells auf der Karte setzen (null = zurück zur IFC-Georeferenz).
   *  Ändert die Ausrichtung im 3D-Viewer, darum wird die Szene neu aufgebaut. */
  const setModelManualGeo = useCallback(
    async (modelId: string, m: ManualGeoref | null) => {
      const entry = modelsRef.current.get(modelId);
      if (!entry) return;
      entry.manualGeo = m;
      entry.manualOffset = [0, 0, 0];
      setModelList((prev) =>
        prev.map((x) =>
          x.modelId === modelId
            ? {
                ...x,
                offsetX: 0,
                offsetY: 0,
                offsetZ: 0,
                hasAlignmentSignal: !!entry.georef.info.mapConversion || entry.hasLargeCoordinates || !!m,
              }
            : x,
        ),
      );
      await rebuildScene();
    },
    [rebuildScene],
  );

  const setModelEpsg = useCallback(
    async (modelId: string, epsg: number | null) => {
      const entry = modelsRef.current.get(modelId);
      if (!entry) return;
      entry.epsgOverride = epsg;
      await rebuildScene();
    },
    [rebuildScene],
  );

  /** Lage und Umriss jedes Modells für das Karten-Panel. Nur gerechnet, solange es offen ist. */
  const geoModels: GeoModel[] = useMemo(() => {
    if (!geoOpen) return [];
    const entries = Array.from(modelsRef.current.values());
    const deltas = computeAlignmentDeltas(
      entries.map((e) => ({
        georef: e.georef,
        hasLargeCoordinates: e.hasLargeCoordinates,
        manual: e.manualGeo,
        epsgOverride: e.epsgOverride,
      })),
    );
    return entries.map((e, i) => {
      const d = deltas[i] ?? [0, 0, 0];
      const [mx, , mz] = e.manualOffset;
      const hull = e.cachedMeshes.length
        ? hullFromPositions(
            e.cachedMeshes.map((m) => m.positions),
            [d[0] + mx, d[2] + mz],
            e.hasLargeCoordinates && e.rtcShift ? e.rtcShift : undefined,
          )
        : null;
      const placement = placementFromGeoref(e.georef.info, {
        hasLargeCoordinates: e.hasLargeCoordinates,
        manual: e.manualGeo,
        epsgOverride: e.epsgOverride,
        rawSample: hull && hull.length ? hull[0] : null,
      });
      return { modelId: e.modelId, fileName: e.fileName, placement, hull, nudgeEN: [mx, -mz] as [number, number] };
    });
    // geoTick ändert sich nach jedem Szenenaufbau, modelList bei jeder Änderung der Modellliste
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [geoOpen, modelList, geoTick]);

  const removeModel = useCallback(
    async (modelId: string) => {
      modelsRef.current.delete(modelId);
      setModelList((prev) => prev.filter((m) => m.modelId !== modelId));
      await rebuildScene();
    },
    [rebuildScene],
  );

  const toggleModelVisibility = useCallback(
    (modelId: string) => {
      setModelList((prev) => {
        const next = prev.map((m) => (m.modelId === modelId ? { ...m, visible: !m.visible } : m));
        recomputeHiddenIds(next);
        return next;
      });
    },
    [recomputeHiddenIds],
  );

  /** Update a draft X/Y/Z offset value (just local UI state — doesn't move
   *  anything until "Apply" commits it). */
  const updateOffsetField = useCallback((modelId: string, axis: 'offsetX' | 'offsetY' | 'offsetZ', value: number) => {
    setModelList((prev) => prev.map((m) => (m.modelId === modelId ? { ...m, [axis]: value } : m)));
  }, []);

  /** Commit a model's draft X/Y/Z offset and rebuild the scene so it takes
   *  effect. Manual, since with no real georeferencing there's no data to
   *  compute the correct offset from — the person has to supply it. */
  const applyManualOffset = useCallback(
    async (modelId: string) => {
      const summary = modelList.find((m) => m.modelId === modelId);
      const entry = modelsRef.current.get(modelId);
      if (!summary || !entry) return;
      entry.manualOffset = [summary.offsetX, summary.offsetY, summary.offsetZ];
      await rebuildScene();
    },
    [modelList, rebuildScene],
  );

  const resetManualOffset = useCallback(
    async (modelId: string) => {
      const entry = modelsRef.current.get(modelId);
      if (!entry) return;
      entry.manualOffset = [0, 0, 0];
      setModelList((prev) =>
        prev.map((m) => (m.modelId === modelId ? { ...m, offsetX: 0, offsetY: 0, offsetZ: 0 } : m)),
      );
      await rebuildScene();
    },
    [rebuildScene],
  );

  /**
   * Level every other loaded model so its lowest point sits at the same
   * height (render Y) as the reference model's lowest point — addresses
   * "models not sitting on the same base plane" without needing any real
   * georeferencing data: it only compares each model's own geometry extent,
   * adding a Y-only manual offset on top of whatever alignment (georef or
   * manual) is already applied. Horizontal (X/Z) position is untouched —
   * pair this with "Align by 2 points" or manual X/Z nudges for that.
   */
  const snapToSameBaseHeight = useCallback(async () => {
    const referenceId = heightReferenceId ?? modelList[0]?.modelId ?? null;
    if (!referenceId) return;
    const referenceEntry = modelsRef.current.get(referenceId);
    const referenceBounds = referenceEntry ? computeMeshBounds(referenceEntry.cachedMeshes) : null;
    if (!referenceBounds) {
      setStatus('Reference model has no loaded geometry yet — wait for it to finish loading.');
      return;
    }

    setSnappingHeights(true);
    try {
      let changedCount = 0;
      let skippedCount = 0;
      for (const [modelId, entry] of modelsRef.current) {
        if (modelId === referenceId) continue;
        const bounds = computeMeshBounds(entry.cachedMeshes);
        if (!bounds) {
          skippedCount++;
          continue;
        }
        const deltaY = referenceBounds.min[1] - bounds.min[1];
        if (Math.abs(deltaY) < 1e-4) continue;
        entry.manualOffset = [entry.manualOffset[0], entry.manualOffset[1] + deltaY, entry.manualOffset[2]];
        changedCount++;
      }

      if (changedCount === 0 && skippedCount === 0) {
        setStatus('Models already sit on the same base height.');
        return;
      }

      await rebuildScene();
      setModelList((prev) =>
        prev.map((m) => {
          const entry = modelsRef.current.get(m.modelId);
          if (!entry) return m;
          return { ...m, offsetX: entry.manualOffset[0], offsetY: entry.manualOffset[1], offsetZ: entry.manualOffset[2] };
        }),
      );
      setStatus(
        'Snapped ' + changedCount + ' model(s) to the same base height' +
          (skippedCount > 0 ? ' (' + skippedCount + ' skipped — not loaded yet)' : '') + '.',
      );
    } finally {
      setSnappingHeights(false);
    }
  }, [heightReferenceId, modelList, rebuildScene]);

  /**
   * Exact alignment from shared elements. When two exports of the same project
   * (e.g. IFC2X3 and IFC4) keep the same IFC GlobalIds, every shared element is
   * a known pair of identical points. For each element we compare the centre of
   * its bounding box in both models; the per-axis MEDIAN of those differences is
   * the translation (robust against elements that were edited/moved), and the
   * spread shows how trustworthy the result is. Translation only (no rotation).
   */
  const alignBySharedElements = useCallback(async () => {
    const referenceId = heightReferenceId ?? modelList[0]?.modelId ?? null;
    const referenceEntry = referenceId ? modelsRef.current.get(referenceId) : undefined;
    if (!referenceEntry) return;

    const centersByGuid = (entry: ModelEntry) => {
      // GeometryIndex resolves per-vertex entity ids, so this also works for
      // merged colour batches where one mesh holds many elements.
      const geo = new GeometryIndex(entry.cachedMeshes);
      const out = new Map<string, [number, number, number]>();
      for (const [guid, localId] of entry.guidMap) {
        const b = geo.bboxes.get(localId + entry.offset);
        if (b) out.set(guid, [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2]);
      }
      return out;
    };
    const median = (v: number[]) => {
      const a = [...v].sort((x, y) => x - y);
      const m = a.length >> 1;
      return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
    };

    setSnappingHeights(true);
    try {
      const refCenters = centersByGuid(referenceEntry);
      const report: string[] = [];
      let changed = 0;
      for (const [modelId, entry] of modelsRef.current) {
        if (modelId === referenceId) continue;
        const centers = centersByGuid(entry);
        const diffs: number[][] = [[], [], []];
        for (const [guid, c] of centers) {
          const r = refCenters.get(guid);
          if (!r) continue;
          for (let k = 0; k < 3; k++) diffs[k].push(r[k] - c[k]);
        }
        const n = diffs[0].length;
        if (n < 3) {
          report.push(entry.fileName + ': only ' + n + ' shared element(s) (same GlobalId) — not enough; use Align by 2 points.');
          continue;
        }
        const delta = diffs.map(median) as [number, number, number];
        const spread = Math.max(...diffs.map((d, k) => median(d.map((x) => Math.abs(x - delta[k])))));
        entry.manualOffset = [
          entry.manualOffset[0] + delta[0],
          entry.manualOffset[1] + delta[1],
          entry.manualOffset[2] + delta[2],
        ];
        changed++;
        report.push(
          entry.fileName + ': ' + n + ' shared elements, moved by (' + delta.map((x) => x.toFixed(3)).join(', ') +
            ') m, typical remaining error ' + (spread * 1000).toFixed(1) + ' mm' +
            (spread > 0.05 ? ' — large: models may be rotated or differ' : ''),
        );
      }
      if (changed > 0) {
        await rebuildScene();
        setModelList((prev) =>
          prev.map((m) => {
            const e = modelsRef.current.get(m.modelId);
            return e ? { ...m, offsetX: e.manualOffset[0], offsetY: e.manualOffset[1], offsetZ: e.manualOffset[2] } : m;
          }),
        );
      }
      setStatus(report.join(' | ') || 'Nothing to align.');
    } finally {
      setSnappingHeights(false);
    }
  }, [heightReferenceId, modelList, rebuildScene]);

  /** Align by overall model extents — for models from different disciplines
   *  that share no elements. 'corner' matches each model's min corner (X/Y/Z)
   *  to the reference's (good when both cover the same building footprint);
   *  'center' matches the footprint centre (X/Z) and the base height (Y). */
  const alignByExtents = useCallback(
    async (mode: 'corner' | 'center') => {
      const referenceId = heightReferenceId ?? modelList[0]?.modelId ?? null;
      const referenceEntry = referenceId ? modelsRef.current.get(referenceId) : undefined;
      const ref = referenceEntry ? computeMeshBounds(referenceEntry.cachedMeshes) : null;
      if (!ref) {
        setStatus('Reference model has no loaded geometry yet.');
        return;
      }
      let changed = 0;
      for (const [modelId, entry] of modelsRef.current) {
        if (modelId === referenceId) continue;
        const b = computeMeshBounds(entry.cachedMeshes);
        if (!b) continue;
        const d: [number, number, number] =
          mode === 'corner'
            ? [ref.min[0] - b.min[0], ref.min[1] - b.min[1], ref.min[2] - b.min[2]]
            : [
                (ref.min[0] + ref.max[0]) / 2 - (b.min[0] + b.max[0]) / 2,
                ref.min[1] - b.min[1],
                (ref.min[2] + ref.max[2]) / 2 - (b.min[2] + b.max[2]) / 2,
              ];
        entry.manualOffset = [entry.manualOffset[0] + d[0], entry.manualOffset[1] + d[1], entry.manualOffset[2] + d[2]];
        changed++;
      }
      if (changed > 0) {
        await rebuildScene();
        setModelList((prev) =>
          prev.map((m) => {
            const e = modelsRef.current.get(m.modelId);
            return e ? { ...m, offsetX: e.manualOffset[0], offsetY: e.manualOffset[1], offsetZ: e.manualOffset[2] } : m;
          }),
        );
      }
      setStatus('Aligned ' + changed + ' model(s) by ' + (mode === 'corner' ? 'min corner' : 'footprint centre + base height') + ' (approximate — verify, then refine with Align by 2 points).');
    },
    [heightReferenceId, modelList, rebuildScene],
  );

  /**
   * For models flagged "needs manual alignment" (no IfcMapConversion/ePSet
   * georeferencing AND no survey-scale raw coordinates — see
   * ModelSummary.hasAlignmentSignal) there is no data to compute a real-
   * world position from, so they render at their own tiny local origin,
   * nowhere near a georeferenced model's real-world coordinates. That's a
   * HORIZONTAL displacement, not a height one — "Snap to same base height"
   * correctly leaves it alone since their local Y (often authored to start
   * near 0 regardless of real elevation) can already coincidentally match.
   *
   * This centers each such model's horizontal (X/Z) footprint onto the
   * reference model's horizontal footprint, and also levels its lowest
   * point to the reference's — a one-click rough placement for files with
   * zero shared coordinate data. It's not exact (true position still needs
   * "Align by 2 points" or real georeferencing), but it brings the model
   * into view next to the others instead of leaving it stranded wherever
   * its raw local coordinates happen to fall.
   */
  const centerUnalignedModels = useCallback(async () => {
    const referenceSummary = modelList.find((m) => m.hasAlignmentSignal) ?? null;
    const referenceId = referenceSummary?.modelId ?? null;
    if (!referenceId) {
      setStatus('No model with real coordinate data (georeferencing or survey-scale coordinates) is loaded to center the others on.');
      return;
    }
    const referenceEntry = modelsRef.current.get(referenceId);
    const referenceBounds = referenceEntry ? computeMeshBounds(referenceEntry.cachedMeshes) : null;
    if (!referenceBounds) {
      setStatus('Reference model has no loaded geometry yet — wait for it to finish loading.');
      return;
    }
    const refCenterX = (referenceBounds.min[0] + referenceBounds.max[0]) / 2;
    const refCenterZ = (referenceBounds.min[2] + referenceBounds.max[2]) / 2;
    const refMinY = referenceBounds.min[1];

    setSnappingHeights(true);
    try {
      let changedCount = 0;
      let skippedCount = 0;
      for (const summary of modelList) {
        if (summary.modelId === referenceId || summary.hasAlignmentSignal) continue;
        const entry = modelsRef.current.get(summary.modelId);
        const bounds = entry ? computeMeshBounds(entry.cachedMeshes) : null;
        if (!entry || !bounds) {
          skippedCount++;
          continue;
        }
        const centerX = (bounds.min[0] + bounds.max[0]) / 2;
        const centerZ = (bounds.min[2] + bounds.max[2]) / 2;
        const deltaX = refCenterX - centerX;
        const deltaY = refMinY - bounds.min[1];
        const deltaZ = refCenterZ - centerZ;
        entry.manualOffset = [
          entry.manualOffset[0] + deltaX,
          entry.manualOffset[1] + deltaY,
          entry.manualOffset[2] + deltaZ,
        ];
        changedCount++;
      }

      if (changedCount === 0) {
        setStatus(
          skippedCount > 0
            ? 'Nothing to center yet — the unreferenced model(s) haven\'t finished loading.'
            : 'No unreferenced models to center — every loaded model already has real coordinate data.',
        );
        return;
      }

      await rebuildScene();
      setModelList((prev) =>
        prev.map((m) => {
          const entry = modelsRef.current.get(m.modelId);
          if (!entry) return m;
          return { ...m, offsetX: entry.manualOffset[0], offsetY: entry.manualOffset[1], offsetZ: entry.manualOffset[2] };
        }),
      );
      setStatus(
        'Centered ' + changedCount + ' unreferenced model(s) onto "' + (referenceSummary?.fileName ?? 'reference') + '"' +
          (skippedCount > 0 ? ' (' + skippedCount + ' skipped — not loaded yet)' : '') +
          '. Fine-tune with Align by 2 points or manual nudge if needed.',
      );
    } finally {
      setSnappingHeights(false);
    }
  }, [modelList, rebuildScene]);

  // Keep the height-reference selection valid as models are added/removed —
  // default to the first loaded model, and fall back the same way if the
  // chosen reference model is removed.
  useEffect(() => {
    if (modelList.length === 0) {
      setHeightReferenceId(null);
      return;
    }
    if (!heightReferenceId || !modelList.some((m) => m.modelId === heightReferenceId)) {
      setHeightReferenceId(modelList[0].modelId);
    }
  }, [modelList, heightReferenceId]);

  // Whenever the model list changes (add/remove), federation ranges may have
  // shifted (rebuildScene re-registers every model), so recompute the hidden
  // set from the current visibility flags once rebuildScene settles.
  useEffect(() => {
    recomputeHiddenIds(modelList);
  }, [modelList, recomputeHiddenIds, busy]);

  const loadBcf = useCallback(async (file: File) => {
    try {
      setStatus('Reading BCF file...');
      const project = await readBCF(file);
      setBcfProject(project);
      setActiveTopicGuid(null);
      setStatus(project.topics.size + ' BCF topic(s) loaded from ' + file.name + '.');
    } catch (error) {
      console.error(error);
      setStatus(error instanceof Error ? error.message : 'Failed to read BCF file.');
    }
  }, []);

  /** Open the "New BCF ticket" modal, snapshotting the current canvas as
   *  the viewpoint preview image right away (before any dialog repaint). */
  const openCreateTicket = useCallback(() => {
    try {
      setTicketSnapshot(canvasRef.current?.toDataURL('image/png') ?? null);
    } catch (error) {
      console.error('Snapshot capture failed:', error);
      setTicketSnapshot(null);
    }
    setBcfCreateOpen(true);
  }, []);

  /**
   * Build a new BCF topic + viewpoint from the current camera/selection and
   * add it to the in-memory BCF project (creating one if this is the first
   * ticket). Nothing is written to disk here — use "Export BCF" for that.
   */
  const handleCreateTicket = useCallback((fields: NewTicketFields) => {
    const viewer = viewerRef.current;
    if (!viewer) return;

    const camera = viewer.renderer.getCamera();
    const cameraState: ViewerCameraState = {
      position: camera.getPosition(),
      target: camera.getTarget(),
      up: camera.getUp(),
      fov: camera.getFOV(),
      isOrthographic: camera.getProjectionMode() === 'orthographic',
    };

    const modelBounds = viewer.renderer.getModelBounds();
    const bounds: ViewerBounds | undefined = modelBounds
      ? { min: modelBounds.min, max: modelBounds.max }
      : undefined;

    // Reverse-lookup: current selection is GLOBAL expressIds; BCF references
    // components by IFC GlobalId, so invert the guid->global map we already
    // maintain for BCF import/jump-to-topic.
    const reverseGuidMap = new Map<number, string>();
    for (const [guid, globalId] of guidMapRef.current) reverseGuidMap.set(globalId, guid);
    const selectedGuids = Array.from(selectedIdsRef.current)
      .map((id) => reverseGuidMap.get(id))
      .filter((guid): guid is string => guid !== undefined);

    const viewpoint = createViewpoint({
      camera: cameraState,
      sectionPlane: sectionPlaneRef.current.enabled ? sectionPlaneRef.current : undefined,
      bounds,
      snapshot: ticketSnapshot ?? undefined,
      selectedGuids: selectedGuids.length > 0 ? selectedGuids : undefined,
    });

    const author = fields.author.trim() || 'unknown@example.com';
    const topic = createBCFTopic({
      title: fields.title.trim(),
      description: fields.description.trim() || undefined,
      author,
      topicType: fields.topicType.trim() || undefined,
      topicStatus: fields.topicStatus.trim() || undefined,
      priority: fields.priority.trim() || undefined,
      assignedTo: fields.assignedTo.trim() || undefined,
      dueDate: fields.dueDate || undefined,
      labels: fields.labels.trim()
        ? fields.labels.split(',').map((l) => l.trim()).filter(Boolean)
        : undefined,
    });
    if (fields.stage.trim()) topic.stage = fields.stage.trim();

    addViewpointToTopic(topic, viewpoint);
    if (fields.comment.trim()) {
      addCommentToTopic(topic, createBCFComment({ author, comment: fields.comment.trim(), viewpointGuid: viewpoint.guid }));
    }

    setBcfProject((prev) => {
      const project = prev ?? createBCFProject({ name: 'AI-IFC Operator session' });
      addTopicToProject(project, topic);
      return { ...project };
    });

    setBcfCreateOpen(false);
    setStatus('Created BCF ticket "' + fields.title + '".');
  }, [ticketSnapshot]);

  const handleExportBcf = useCallback(async () => {
    if (!bcfProject || bcfProject.topics.size === 0) return;
    try {
      setStatus('Exporting BCF...');
      const blob = await writeBCF(bcfProject);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = (bcfProject.name || 'issues').replace(/[^\w.-]+/g, '_') + '.bcfzip';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setStatus('Exported ' + bcfProject.topics.size + ' topic(s) to a .bcfzip file.');
    } catch (error) {
      console.error(error);
      setStatus(error instanceof Error ? error.message : 'Failed to export BCF.');
    }
  }, [bcfProject]);

  /**
   * Run clash detection across every indexed, currently-loaded model, using
   * the discipline matrix (Navisworks/BIM-Collab-ZOOM-style: Architecture vs
   * Structure, MEP vs Structure, etc.) at "hard" (interpenetration) mode.
   *
   * Reuses geometry already cached from the last render (cachedMeshes are
   * already in final global-id, aligned render-space form) rather than
   * re-parsing — but does need each model's raw IfcDataStore for element
   * tags/names/storeys and void/host exclusions, which @ifc-lite/clash's
   * STEP adapter derives from IFC relationships.
   */
  const runClashDetection = useCallback(async () => {
    const entries = Array.from(modelsRef.current.values()).filter(
      (e) => e.dataStore && e.cachedMeshes.length > 0,
    );
    if (entries.length === 0) {
      setClashError('No indexed models with geometry are available yet.');
      return;
    }

    setClashError(null);
    setClashRunning(true);
    setClashProgress(null);
    setClashResult(null);
    setClashGroups([]);

    try {
      const allElements: import('@ifc-lite/clash').ClashElement[] = [];
      const mergedExclusions: ExclusionSet = new Set();

      for (const entry of entries) {
        // No `federation`/`worldTransform`: cachedMeshes already carry global
        // expressIds and final aligned positions, so identity is correct here.
        const { elements, exclusions } = elementsFromStep({
          store: entry.dataStore!,
          meshes: entry.cachedMeshes,
          modelId: entry.modelId,
        });
        allElements.push(...elements);
        for (const key of exclusions) mergedExclusions.add(key);
      }

      const rules = disciplineMatrixRules('hard');
      const engine = createClashEngine();
      const result = await engine.run(allElements, rules, {
        tolerance: 0.02,
        excludeVoidsAndHosts: true,
        exclusions: mergedExclusions,
        onProgress: (p) => setClashProgress({ done: p.done, total: p.total }),
      });

      setClashResult(result);
      setClashGroups(groupClashes(result, { by: 'typePair' }));
      setClashReviews(new Map());
      setStatus(result.clashes.length + ' clash(es) found across ' + entries.length + ' model(s).');
    } catch (error) {
      console.error(error);
      setClashError(error instanceof Error ? error.message : 'Clash detection failed.');
    } finally {
      setClashRunning(false);
      setClashProgress(null);
    }
  }, []);

  /** Select both elements of a clash (3D highlight) and frame the camera on
   *  the overlap region, without touching whichever right-hand dock is open. */
  const selectClash = useCallback((clash: Clash) => {
    const viewer = viewerRef.current;
    selectedIdsRef.current = new Set([clash.a.ref, clash.b.ref]);
    setSelectionSize(2);
    setSelectedEntityId(clash.a.ref);
    if (viewer) {
      const [minX, minY, minZ] = clash.bounds.min;
      const [maxX, maxY, maxZ] = clash.bounds.max;
      void viewer.renderer
        .getCamera()
        .frameBounds({ x: minX, y: minY, z: minZ }, { x: maxX, y: maxY, z: maxZ });
    }
  }, []);

  const setClashReviewStatus = useCallback((clash: Clash, status: ClashReviewStatus) => {
    setClashReviews((prev) => {
      const next = new Map(prev);
      next.set(clashReviewKey(clash), status);
      return next;
    });
  }, []);

  /** Export the current clash result as BCF topics (one per type-pair group),
   *  merged into the same in-memory BCF project the ticket-authoring feature
   *  uses — so clashes and manually-created tickets export together. */
  const exportClashesToBcf = useCallback(
    async (author: string) => {
      if (!clashResult || clashGroups.length === 0) return;
      try {
        setStatus('Exporting clashes to BCF...');
        const project = await createBCFFromClashResult(clashResult, clashGroups, {
          author: author.trim() || 'unknown@example.com',
          reviewStatusOf: (clash) => clashReviews.get(clashReviewKey(clash)) ?? 'open',
          modelNameOf: (modelId) => modelsRef.current.get(modelId)?.fileName ?? modelId,
          projectName: 'Clash Detection',
        });

        setBcfProject((prev) => {
          const target = prev ?? project;
          if (prev) {
            for (const [guid, topic] of project.topics) target.topics.set(guid, topic);
          }
          return { ...target };
        });

        setStatus('Exported ' + project.topics.size + ' clash topic(s) to BCF.');
      } catch (error) {
        console.error(error);
        setStatus(error instanceof Error ? error.message : 'Failed to export clashes to BCF.');
      }
    },
    [clashResult, clashGroups, clashReviews],
  );

  /**
   * Jump the camera to a BCF topic's first viewpoint and highlight the
   * components it references, across whichever federated model(s) they
   * belong to (guidMapRef is already in GLOBAL expressId space).
   */
  const jumpToTopic = useCallback((topic: BCFTopic) => {
    const viewer = viewerRef.current;
    if (!viewer) return;
    const viewpoint = topic.viewpoints[0];
    if (!viewpoint) {
      setStatus('Topic "' + topic.title + '" has no viewpoint to jump to.');
      return;
    }

    const renderer = viewer.renderer;
    const modelBounds = renderer.getModelBounds();
    const bounds: ViewerBounds | undefined = modelBounds
      ? { min: modelBounds.min, max: modelBounds.max }
      : undefined;

    const state = extractViewpointState(viewpoint, bounds);
    const camera = renderer.getCamera();

    if (state.camera) {
      camera.setFOV(state.camera.fov);
      void camera.animateToWithUp(state.camera.position, state.camera.target, state.camera.up, 600);
    }

    const guidMap = guidMapRef.current;
    const nextSelected = new Set<number>();
    for (const guid of state.selectedGuids) {
      const id = guidMap.get(guid);
      if (id !== undefined) nextSelected.add(id);
    }
    for (const entry of state.coloredGuids) {
      for (const guid of entry.guids) {
        const id = guidMap.get(guid);
        if (id !== undefined) nextSelected.add(id);
      }
    }
    selectedIdsRef.current = nextSelected;

    if (!state.camera && nextSelected.size > 0) {
      let min: [number, number, number] | null = null;
      let max: [number, number, number] | null = null;
      for (const id of nextSelected) {
        const box = renderer.getScene().getEntityBoundingBox(id);
        if (!box) continue;
        if (!min || !max) {
          min = [box.min.x, box.min.y, box.min.z];
          max = [box.max.x, box.max.y, box.max.z];
        } else {
          min = [Math.min(min[0], box.min.x), Math.min(min[1], box.min.y), Math.min(min[2], box.min.z)];
          max = [Math.max(max[0], box.max.x), Math.max(max[1], box.max.y), Math.max(max[2], box.max.z)];
        }
      }
      if (min && max) {
        void camera.frameBounds({ x: min[0], y: min[1], z: min[2] }, { x: max[0], y: max[1], z: max[2] });
      }
    }

    setActiveTopicGuid(topic.guid);
    setStatus('Jumped to "' + topic.title + '" (' + nextSelected.size + ' element(s) highlighted).');
  }, []);

  const onFileChange = useCallback(
    async (event: ChangeEvent<HTMLInputElement>) => {
      const files = Array.from(event.target.files ?? []);
      if (files.length === 0) return;
      await addModelFiles(files);
      event.target.value = '';
    },
    [addModelFiles],
  );

  const onBcfFileChange = useCallback(
    async (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      if (!file) return;
      await loadBcf(file);
      event.target.value = '';
    },
    [loadBcf],
  );

  const onDrop = useCallback(
    async (event: DragEvent<HTMLElement>) => {
      event.preventDefault();
      setIsDragActive(false);
      if (!ready || busy) return;
      const files = Array.from(event.dataTransfer.files ?? []);
      if (files.length === 0) return;

      const bcfFile = files.find((f) => /\.(bcf|bcfzip)$/i.test(f.name));
      const ifcFiles = files.filter((f) => !/\.(bcf|bcfzip)$/i.test(f.name));

      if (ifcFiles.length > 0) await addModelFiles(ifcFiles);
      if (bcfFile) await loadBcf(bcfFile);
    },
    [addModelFiles, busy, loadBcf, ready],
  );

  const onDragEnter = useCallback((event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    setIsDragActive(true);
  }, []);

  const onDragLeave = useCallback((event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    if (event.currentTarget === event.target) setIsDragActive(false);
  }, []);

  const openFilePicker = useCallback(() => {
    if (!ready || busy) return;
    fileInputRef.current?.click();
  }, [busy, ready]);

  const openBcfPicker = useCallback(() => {
    bcfInputRef.current?.click();
  }, []);

  const goHome = useCallback(() => {
    viewerRef.current?.renderer.fitToView();
  }, []);

  /**
   * Bridge for the AI chat's "filter_elements"/"reset_view" tools: given a
   * set of GLOBAL expressIds the model decided match the person's question
   * (already offset-adjusted by ChatPanel using modelsForPanels' `offset`),
   * highlight them in the 3D view and, when `isolate` is set, hide every
   * other currently-loaded element so only the matches remain visible.
   * Passing an empty id set with `isolate: false` clears the AI-driven
   * selection and restores each model's normal visibility toggle state.
   */
  const applyAiFilter = useCallback(
    (globalIds: number[], options: { isolate: boolean }) => {
      const set = new Set(globalIds);
      selectedIdsRef.current = set;
      setSelectionSize(set.size);
      setSelectedEntityId(set.size > 0 ? globalIds[globalIds.length - 1] : null);

      if (options.isolate && set.size > 0) {
        const hidden = new Set<number>();
        for (const summary of modelList) {
          const range = federationRegistry.getGlobalIdRange(summary.modelId);
          if (!range) continue;
          for (let id = range.start; id < range.end; id++) {
            if (!set.has(id)) hidden.add(id);
          }
        }
        hiddenIdsRef.current = hidden;
      } else {
        recomputeHiddenIds(modelList);
      }

      const viewer = viewerRef.current;
      if (viewer && set.size > 0) {
        let min: [number, number, number] | null = null;
        let max: [number, number, number] | null = null;
        for (const id of set) {
          const box = viewer.renderer.getScene().getEntityBoundingBox(id);
          if (!box) continue;
          if (!min || !max) {
            min = [box.min.x, box.min.y, box.min.z];
            max = [box.max.x, box.max.y, box.max.z];
          } else {
            min = [Math.min(min[0], box.min.x), Math.min(min[1], box.min.y), Math.min(min[2], box.min.z)];
            max = [Math.max(max[0], box.max.x), Math.max(max[1], box.max.y), Math.max(max[2], box.max.z)];
          }
        }
        if (min && max) {
          void viewer.renderer.getCamera().frameBounds({ x: min[0], y: min[1], z: min[2] }, { x: max[0], y: max[1], z: max[2] });
        }
      } else if (viewer && set.size === 0 && !options.isolate) {
        viewer.renderer.fitToView();
      }
    },
    [modelList, recomputeHiddenIds],
  );

  /** Ribbon "Elements" tab: clear any selection/AI isolation and restore
   *  every model's normal visibility — same bridge the AI chat's reset_view
   *  tool uses. */
  const clearSelection = useCallback(() => {
    applyAiFilter([], { isolate: false });
  }, [applyAiFilter]);

  /** Ribbon "Elements" tab: make every loaded model visible again,
   *  regardless of per-model hide toggles or an active AI isolation. */
  const showAllModels = useCallback(() => {
    setModelList((prev) => {
      const next = prev.map((m) => ({ ...m, visible: true }));
      recomputeHiddenIds(next);
      return next;
    });
    setStatus('All models shown.');
  }, [recomputeHiddenIds]);

  const goToPresetView = useCallback((view: 'top' | 'front' | 'right') => {
    const viewer = viewerRef.current;
    if (!viewer) return;
    const bounds = viewer.renderer.getModelBounds();
    viewer.renderer.getCamera().setPresetView(view, bounds ?? undefined);
  }, []);

  /** Ribbon "Elements" tab: fly the camera to frame just the current
   *  selection (falls back to fitting the whole scene if nothing's
   *  selected), without changing what's selected. */
  const fitToSelection = useCallback(() => {
    const viewer = viewerRef.current;
    if (!viewer) return;
    const selected = selectedIdsRef.current;
    if (selected.size === 0) {
      viewer.renderer.fitToView();
      return;
    }
    let min: [number, number, number] | null = null;
    let max: [number, number, number] | null = null;
    for (const id of selected) {
      const box = viewer.renderer.getScene().getEntityBoundingBox(id);
      if (!box) continue;
      if (!min || !max) {
        min = [box.min.x, box.min.y, box.min.z];
        max = [box.max.x, box.max.y, box.max.z];
      } else {
        min = [Math.min(min[0], box.min.x), Math.min(min[1], box.min.y), Math.min(min[2], box.min.z)];
        max = [Math.max(max[0], box.max.x), Math.max(max[1], box.max.y), Math.max(max[2], box.max.z)];
      }
    }
    if (min && max) {
      void viewer.renderer.getCamera().frameBounds({ x: min[0], y: min[1], z: min[2] }, { x: max[0], y: max[1], z: max[2] });
    }
  }, []);

  const toggleSection = useCallback(() => {
    setSectionPlane((prev) => ({ ...prev, enabled: !prev.enabled }));
  }, []);

  const setSectionAxis = useCallback((axis: SectionPlaneAxis) => {
    setSectionPlane((prev) => ({ ...prev, axis }));
  }, []);

  const setSectionPosition = useCallback((position: number) => {
    setSectionPlane((prev) => ({ ...prev, position }));
  }, []);

  const toggleSectionFlip = useCallback(() => {
    setSectionPlane((prev) => ({ ...prev, flipped: !prev.flipped }));
  }, []);

  const topics = bcfProject ? Array.from(bcfProject.topics.values()) : [];

  // Derived, per-render view of loaded models for the Hierarchy/Chat panels —
  // recomputed whenever modelList changes, reading the latest ifcQuery/offset
  // (which live in the modelsRef map, updated by background indexing/rebuilds).
  const modelsForPanels = useMemo(
    () =>
      modelList.map((summary) => {
        const entry = modelsRef.current.get(summary.modelId);
        return {
          modelId: summary.modelId,
          fileName: summary.fileName,
          ifcQuery: entry?.ifcQuery ?? null,
          offset: entry?.offset ?? 0,
        };
      }),
    [modelList],
  );

  /* ------------------------------------------------------------------ GSZ rule check */
  /** gszOpen = GSZ-Prüfung als eigenes, verschiebbares Fenster. Standard ist angedockt im Inspector. */
  const [gszOpen, setGszOpen] = useState(false);
  const [gszDockOpen, setGszDockOpen] = useState(true);
  const [gszDockFrac, setGszDockFrac] = useState(0.6);
  const dockRef = useRef<HTMLElement | null>(null);
  const lsJson = <T,>(key: string, fallback: T): T => {
    try { return JSON.parse(localStorage.getItem(key) ?? '') as T; } catch { return fallback; }
  };
  const [gszEnabled, setGszEnabled] = useState<Record<string, boolean>>(() => lsJson('ifc-lite-viewer:gsz-enabled', {}));
  const [gszTitles, setGszTitles] = useState<Record<string, string>>(() => lsJson('ifc-lite-viewer:gsz-titles', {}));
  const [gszRoles, setGszRoles] = useState<Record<string, Role>>({});
  const [gszRulesText, setGszRulesText] = useState<string>(() => {
    try {
      return localStorage.getItem('ifc-lite-viewer:gsz-rules') ?? JSON.stringify(DEFAULT_RULES, null, 2);
    } catch {
      return JSON.stringify(DEFAULT_RULES, null, 2);
    }
  });
  const [gszParams, setGszParams] = useState<CheckParams>(() => {
    try {
      return { ...DEFAULT_PARAMS, ...(JSON.parse(localStorage.getItem('ifc-lite-viewer:gsz-params') ?? '{}') as Partial<CheckParams>) };
    } catch {
      return DEFAULT_PARAMS;
    }
  });
  const [gszCustomRules, setGszCustomRules] = useState<CustomRule[]>(() => {
    try {
      return validateCustomRules(JSON.parse(localStorage.getItem('ifc-lite-viewer:gsz-custom-rules') ?? '[]')).rules;
    } catch {
      return [];
    }
  });
  const gszCustomRulesRef = useRef<CustomRule[]>(gszCustomRules);
  const [gszCustomResults, setGszCustomResults] = useState<CheckResult[]>([]);
  const [gszResults, setGszResults] = useState<CheckResult[]>([]);
  const [gszCounts, setGszCounts] = useState<{ rule: CategoryRule; count: number }[]>([]);
  const [gszClassErrors, setGszClassErrors] = useState<string[]>([]);
  const [gszRunning, setGszRunning] = useState(false);
  const [gszProgress, setGszProgress] = useState('');
  const [gszInventory, setGszInventory] = useState<GszInventory | null>(null);

  const parsedGszRules = useMemo((): { rules: CategoryRule[]; error: string | null } => {
    try {
      const rules = JSON.parse(gszRulesText) as CategoryRule[];
      if (!Array.isArray(rules) || rules.some((r) => !r || typeof r.id !== 'string' || !r.when)) {
        return { rules: DEFAULT_RULES, error: 'Regeln müssen eine Liste von {id, label, when} sein – es gelten die Standardregeln.' };
      }
      const problems = validateRules(rules);
      return { rules, error: problems.length ? problems.join(' · ') : null };
    } catch (e) {
      return { rules: DEFAULT_RULES, error: 'JSON-Fehler: ' + (e instanceof Error ? e.message : String(e)) + ' – es gelten die Standardregeln.' };
    }
  }, [gszRulesText]);

  useEffect(() => {
    try {
      localStorage.setItem('ifc-lite-viewer:gsz-rules', gszRulesText);
      localStorage.setItem('ifc-lite-viewer:gsz-params', JSON.stringify(gszParams));
      localStorage.setItem('ifc-lite-viewer:gsz-custom-rules', JSON.stringify(gszCustomRules));
    } catch {
      // ignore storage failures
    }
    gszCustomRulesRef.current = gszCustomRules;
  }, [gszRulesText, gszParams, gszCustomRules]);

  useEffect(() => {
    try {
      localStorage.setItem('ifc-lite-viewer:gsz-enabled', JSON.stringify(gszEnabled));
      localStorage.setItem('ifc-lite-viewer:gsz-titles', JSON.stringify(gszTitles));
    } catch {
      // ignore storage failures
    }
  }, [gszEnabled, gszTitles]);

  const gszQuestions: GszQuestion[] = useMemo(
    () => [
      ...BUILTIN_QUESTIONS.map((q) => ({
        id: q.id, title: gszTitles[q.id] || q.title, kind: 'builtin' as const, enabled: gszEnabled[q.id] !== false, needs: q.needs,
      })),
      ...gszCustomRules.map((r) => ({ id: r.id, title: r.title, kind: 'custom' as const, enabled: gszEnabled[r.id] !== false, rule: r })),
    ],
    [gszEnabled, gszTitles, gszCustomRules],
  );

  /** Zeigt die GSZ-Prüfung im Inspector (klappt ihn und den Bereich bei Bedarf auf). */
  const openGsz = useCallback(() => {
    setGszOpen(false);
    setInspectorOpen(true);
    setGszDockOpen(true);
  }, []);

  const onDockSplitMouseDown = useCallback((event: ReactMouseEvent) => {
    event.preventDefault();
    const move = (e: MouseEvent) => {
      const el = dockRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      setGszDockFrac(Math.min(0.85, Math.max(0.2, (r.bottom - e.clientY) / r.height)));
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  }, []);

  const gszRoleOf = useCallback(
    (modelId: string, fileName: string): Role =>
      gszRoles[modelId] ?? (/umgb|umgeb|grundlage|kataster|\bgis\b|bestand|werkleitung|wlk|context/i.test(fileName) ? 'context' : 'project'),
    [gszRoles],
  );

  const checkCacheRef = useRef<{ key: string; value: { elements: CheckElement[]; geo: GeometryIndex } } | null>(null);

  /** Collects every element with geometry (class, name, properties, bbox) from all loaded models. */
  const buildCheckElements = useCallback(async (): Promise<{ elements: CheckElement[]; geo: GeometryIndex }> => {
    const entries = Array.from(modelsRef.current.values());
    const cacheKey = entries
      .map((e) => [e.modelId, e.offset, e.cachedMeshes.length, e.manualOffset.join(','), gszRoleOf(e.modelId, e.fileName)].join(':'))
      .join('|');
    if (checkCacheRef.current?.key === cacheKey) return checkCacheRef.current.value;
    const geo = new GeometryIndex(entries.flatMap((e) => e.cachedMeshes));
    const elements: CheckElement[] = [];
    let n = 0;
    const total = geo.bboxes.size;
    for (const entry of entries) {
      const role = gszRoleOf(entry.modelId, entry.fileName);
      for (const [gid, bbox] of geo.bboxes) {
        const local = gid - entry.offset;
        if (local < 0 || local > entry.maxExpressId) continue;
        let cls = '', name = '', objectType = '', description = '', tag = '';
        const props: Record<string, string> = {};
        try {
          const node = entry.ifcQuery?.entity(local);
          if (node) {
            cls = node.type;
            name = node.name ?? '';
            objectType = node.objectType ?? '';
            description = node.description ?? '';
            tag = node.tag ?? '';
            for (const pset of node.properties()) {
              for (const prop of pset.properties) props[pset.name + '.' + prop.name] = prop.value === null || prop.value === undefined ? '' : String(prop.value);
            }
          }
        } catch {
          // element without readable attributes: keep what we have
        }
        if (cls === 'IfcOpeningElement') continue;
        elements.push({ id: gid, modelId: entry.modelId, modelName: entry.fileName, role, ifcClass: cls, name, objectType, description, tag, props, bbox });
        if (++n % 400 === 0) {
          setGszProgress('Lese Elemente… ' + n + ' / ' + total);
          await new Promise((r) => setTimeout(r, 0));
        }
      }
    }
    checkCacheRef.current = { key: cacheKey, value: { elements, geo } };
    return { elements, geo };
  }, [gszRoleOf]);

  const runGsz = useCallback(
    async (only?: string[]): Promise<CheckResult[]> => {
      setGszRunning(true);
      setGszProgress('Lese Elemente…');
      try {
        const { elements, geo } = await buildCheckElements();
        if (elements.length === 0) {
          setGszProgress('Keine Geometrie geladen – bitte warten, bis die Modelle fertig geladen sind.');
          return [];
        }
        setGszProgress('Prüfe ' + elements.length + ' Elemente…');
        await new Promise((r) => setTimeout(r, 0));
        // Ohne ausdrückliche Auswahl (z. B. durch die KI) gilt die Auswahl aus der Fragenliste.
        const builtinIds = only ?? BUILTIN_QUESTIONS.filter((q) => gszEnabled[q.id] !== false).map((q) => q.id);
        const selectedCustom = gszCustomRulesRef.current.filter((r) => gszEnabled[r.id] !== false);
        const { classification, results: rawResults } = runChecks(elements, geo, parsedGszRules.rules, gszParams, builtinIds);
        const results = rawResults.map((r) => (gszTitles[r.id] ? { ...r, question: gszTitles[r.id] } : r));
        const customResults = runCustomRules(elements, geo, parsedGszRules.rules, selectedCustom, gszParams);
        setGszResults(results);
        setGszCustomResults(customResults);
        setGszClassErrors(classification.errors);
        setGszCounts(parsedGszRules.rules.map((rule) => ({ rule, count: classification.byCategory[rule.id]?.length ?? 0 })));
        setGszInventory(buildInventory(elements));
        const total = results.length + customResults.length;
        setGszProgress('Fertig: ' + elements.length + ' Elemente, ' + total + ' Frage' + (total === 1 ? '' : 'n') + ' geprüft.');
        return [...results, ...customResults];
      } catch (error) {
        setGszProgress('Fehler: ' + (error instanceof Error ? error.message : String(error)));
        return [];
      } finally {
        setGszRunning(false);
      }
    },
    [buildCheckElements, parsedGszRules, gszParams, gszEnabled, gszTitles],
  );

  const runGszInventory = useCallback(async () => {
    setGszRunning(true);
    setGszProgress('Lese Elemente…');
    try {
      const { elements } = await buildCheckElements();
      setGszInventory(buildInventory(elements));
      setGszProgress('');
    } finally {
      setGszRunning(false);
    }
  }, [buildCheckElements]);

  const exportGszCsv = useCallback(() => {
    const esc = (v: string) => '"' + v.replace(/"/g, '""') + '"';
    const rows = [['Frage', 'Status', 'Ergebnis', 'Detail'].map(esc).join(';')];
    for (const r of [...gszResults, ...gszCustomResults]) {
      rows.push([r.question, r.status, r.headline, ''].map(esc).join(';'));
      for (const it of r.items) rows.push([r.question, it.status ?? '', '', it.label].map(esc).join(';'));
    }
    const blob = new Blob(['\ufeff' + rows.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'GSZ-Pruefung.csv';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }, [gszResults, gszCustomResults]);

  /** Entry point for the AI chat tools (`gsz_check`, `gsz_inventory`). */
  const gszForChat = useCallback(
    async (req: {
      action: 'check' | 'inventory' | 'find' | 'rules';
      rules?: unknown;
      replace?: boolean;
      questions?: string[];
      highlight?: string;
      text?: string;
      ifcClass?: string;
      show?: boolean;
      isolate?: boolean;
    }): Promise<string> => {
      if (req.action === 'rules') {
        const { rules, errors } = validateCustomRules(req.rules);
        if (rules.length === 0) return JSON.stringify({ added: 0, errors: errors.length ? errors : ['Keine gültigen Regeln übergeben.'] });
        const next = req.replace ? rules : [...gszCustomRulesRef.current.filter((o) => !rules.some((n) => n.id === o.id)), ...rules];
        gszCustomRulesRef.current = next;
        setGszCustomRules(next);
        setGszRunning(true);
        try {
          const { elements, geo } = await buildCheckElements();
          const results = runCustomRules(elements, geo, parsedGszRules.rules, rules, gszParams);
          setGszCustomResults(runCustomRules(elements, geo, parsedGszRules.rules, next, gszParams));
          openGsz();
          return JSON.stringify({
            added: rules.length,
            errors,
            results: results.map((r) => ({ title: r.question, status: r.status, result: r.headline, details: r.items.slice(0, 8).map((i) => i.label), notes: r.notes })),
          });
        } finally {
          setGszRunning(false);
        }
      }

      if (req.action === 'find') {
        const { elements } = await buildCheckElements();
        const needle = (req.text ?? '').trim().toLowerCase();
        const cls = (req.ifcClass ?? '').trim().toLowerCase();
        const hits = elements.filter(
          (e) =>
            (!cls || e.ifcClass.toLowerCase() === cls) &&
            (!needle || [e.name, e.objectType, e.description, e.tag, e.ifcClass, ...Object.values(e.props)].some((t) => t.toLowerCase().includes(needle))),
        );
        const perModel = new Map<string, number>();
        const names = new Map<string, number>();
        for (const h of hits) {
          perModel.set(h.modelName, (perModel.get(h.modelName) ?? 0) + 1);
          names.set(h.name || '(ohne Name)', (names.get(h.name || '(ohne Name)') ?? 0) + 1);
        }
        if (req.show && hits.length > 0) applyAiFilter(hits.map((h) => h.id), { isolate: !!req.isolate });
        return JSON.stringify({
          total: hits.length,
          per_model: Object.fromEntries(perModel),
          top_names: Array.from(names.entries()).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([n, k]) => n + ' ×' + k),
          highlighted: !!req.show && hits.length > 0,
          note: 'Only elements with 3D geometry in ALL loaded models are searched; text matches name, type, description, tag, IFC class and property values (case-insensitive, contains).',
        });
      }
      if (req.action === 'inventory') {
        const { elements } = await buildCheckElements();
        const inv = buildInventory(elements).map((m) => ({
          model: m.modelName,
          classes: m.classes.slice(0, 25).map((c) => c.ifcClass + ' (' + c.count + '): ' + c.names.join(', ')),
        }));
        setGszInventory(buildInventory(elements));
        return JSON.stringify(inv);
      }
      const only = req.questions && req.questions.length > 0 && !req.questions.includes('all') ? req.questions : undefined;
      const results = await runGsz(only);
      if (results.length === 0) return 'Keine Ergebnisse: Modelle noch nicht fertig geladen oder keine Geometrie.';
      if (req.highlight) {
        const target = results.find((r) => r.id === req.highlight);
        const ids = Array.from(new Set((target?.items ?? []).filter((i) => i.status !== 'ok').flatMap((i) => i.ids)));
        if (ids.length > 0) applyAiFilter(ids, { isolate: false });
      }
      return JSON.stringify(
        results.map((r) => ({
          id: r.id, question: r.question, status: r.status, result: r.headline,
          details: r.items.slice(0, 12).map((i) => i.label), more: Math.max(0, r.items.length - 12), notes: r.notes,
        })),
      );
    },
    [buildCheckElements, runGsz, applyAiFilter, openGsz],
  );

  // Resolve the selected GLOBAL expressId back to its owning model + LOCAL
  // expressId so the Inspector can query that model's own IfcQuery.
  const resolvedInspectorTarget = useMemo(() => {
    if (selectedEntityId === null) return null;
    const location = federationRegistry.fromGlobalId(selectedEntityId);
    if (!location) return null;
    const entry = modelsRef.current.get(location.modelId);
    if (!entry) return null;
    return { ifcQuery: entry.ifcQuery, localId: location.expressId };
  }, [selectedEntityId, modelList]);

  const renderGsz = (mode: 'dock' | 'float') => (
    <GszPanel
      models={modelList.map((m) => ({ modelId: m.modelId, fileName: m.fileName, role: gszRoleOf(m.modelId, m.fileName) }))}
      onRole={(id, role) => setGszRoles((prev) => ({ ...prev, [id]: role }))}
      rulesText={gszRulesText}
      onRulesText={setGszRulesText}
      rulesError={parsedGszRules.error}
      onResetRules={() => setGszRulesText(JSON.stringify(DEFAULT_RULES, null, 2))}
      params={gszParams}
      onParams={setGszParams}
      running={gszRunning}
      progress={gszProgress}
      results={[...gszResults, ...gszCustomResults]}
      counts={gszCounts}
      classificationErrors={gszClassErrors}
      inventory={gszInventory}
      questions={gszQuestions}
      categories={parsedGszRules.rules.map((r) => ({ id: r.id, label: r.label }))}
      onToggle={(id, on) => setGszEnabled((prev) => ({ ...prev, [id]: on }))}
      onAll={(on) => setGszEnabled(Object.fromEntries(gszQuestions.map((q) => [q.id, on])))}
      onRename={(id, title) =>
        setGszTitles((prev) => {
          const next = { ...prev };
          const def = BUILTIN_QUESTIONS.find((q) => q.id === id)?.title;
          if (title && title !== def) next[id] = title;
          else delete next[id];
          return next;
        })
      }
      onSaveCustom={(rule) => {
        setGszCustomRules((prev) => (prev.some((r) => r.id === rule.id) ? prev.map((r) => (r.id === rule.id ? rule : r)) : [...prev, rule]));
        setGszEnabled((prev) => ({ ...prev, [rule.id]: true }));
      }}
      onDeleteCustom={(id) => {
        setGszCustomRules((prev) => prev.filter((r) => r.id !== id));
        setGszCustomResults((prev) => prev.filter((r) => r.id !== id));
      }}
      onRun={() => void runGsz()}
      onInventory={() => void runGszInventory()}
      onHighlight={(ids, isolate) => applyAiFilter(ids, { isolate })}
      onExport={exportGszCsv}
      onCollapse={mode === 'dock' ? () => setGszDockOpen(false) : undefined}
      onPopOut={mode === 'dock' ? () => setGszOpen(true) : undefined}
      onDock={mode === 'float' ? openGsz : undefined}
      onClose={mode === 'float' ? () => setGszOpen(false) : undefined}
    />
  );

  return (
    <div className="shell">
      <input
        ref={fileInputRef}
        className="visuallyHiddenInput"
        type="file"
        accept=".ifc"
        multiple
        disabled={!ready || busy}
        aria-label="Add IFC file(s)"
        onChange={(event) => void onFileChange(event)}
      />
      <input
        ref={bcfInputRef}
        className="visuallyHiddenInput"
        type="file"
        accept=".bcf,.bcfzip"
        aria-label="Choose BCF file"
        onChange={(event) => void onBcfFileChange(event)}
      />

      <header className="ribbon">
        <div className="ribbonTopRow">
          <div className="ribbonBrand">
            <div className="brandMark" aria-hidden="true">AI</div>
            <div>
              <p className="ribbonTitle">AI-IFC Operator</p>
              <p className="eyebrow">Powered by IFC-Lite</p>
            </div>
          </div>
          <nav className="ribbonTabs" role="tablist" aria-label="Ribbon">
            {([
              ['file', 'File'],
              ['home', 'Home'],
              ['view', 'View'],
              ['elements', 'Elements'],
              ['analyze', 'Analyze'],
              ['author', 'Author'],
            ] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={activeRibbonTab === key}
                className={'ribbonTab' + (activeRibbonTab === key ? ' ribbonTabActive' : '')}
                onClick={() => setActiveRibbonTab(key)}
              >
                {label}
              </button>
            ))}
          </nav>
          <button
            type="button"
            className="ribbonCollapse"
            onClick={() => setRibbonCollapsed((v) => !v)}
            title={ribbonCollapsed ? 'Show ribbon' : 'Hide ribbon — more room for the 3D view'}
            aria-label={ribbonCollapsed ? 'Show ribbon' : 'Hide ribbon'}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
              <path d={ribbonCollapsed ? 'M6 9l6 6 6-6' : 'M6 15l6-6 6 6'} strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        </div>

        {!ribbonCollapsed && <div className="ribbonGroups">
          {activeRibbonTab === 'file' && (
            <>
              <div className="ribbonGroup">
                <div className="ribbonGroupButtons">
                  <button type="button" className="ribbonButton" disabled={!ready || busy} onClick={openFilePicker}>
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                      <path d="M12 16V4M12 4l-4 4M12 4l4 4" strokeLinecap="round" strokeLinejoin="round" />
                      <path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                    <span>{busy ? 'Working…' : 'Add IFC file(s)'}</span>
                  </button>
                </div>
                <p className="ribbonGroupLabel">Model</p>
              </div>
              <div className="ribbonDivider" aria-hidden="true" />
              <div className="ribbonGroup">
                <div className="ribbonGroupButtons">
                  <button type="button" className="ribbonButton" onClick={openBcfPicker}>
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                      <path d="M12 21v-9m0 0V4m0 8h7m-7 0H5" strokeLinecap="round" strokeLinejoin="round" />
                      <rect x="3" y="3" width="18" height="18" rx="2" />
                    </svg>
                    <span>Load BCF topics</span>
                  </button>
                  <button
                    type="button"
                    className="ribbonButton"
                    disabled={!bcfProject || bcfProject.topics.size === 0}
                    onClick={() => void handleExportBcf()}
                  >
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                      <path d="M12 3v12m0 0l-4-4m4 4l4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                    <span>Export BCF</span>
                  </button>
                </div>
                <p className="ribbonGroupLabel">Data</p>
              </div>
            </>
          )}

          {activeRibbonTab === 'home' && (
            <>
              <div className="ribbonGroup">
                <div className="ribbonGroupButtons">
                  <button type="button" className="ribbonButton" disabled={!hasModel} onClick={goHome}>
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                      <path d="M3 11l9-7 9 7" strokeLinecap="round" strokeLinejoin="round" />
                      <path d="M5 10v9a1 1 0 0 0 1 1h4v-6h4v6h4a1 1 0 0 0 1-1v-9" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                    <span>Fit to view</span>
                  </button>
                  <button type="button" className="ribbonButton" disabled={!hasModel} onClick={() => goToPresetView('top')}>
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                      <rect x="4" y="4" width="16" height="16" rx="2" />
                      <circle cx="12" cy="12" r="2" />
                    </svg>
                    <span>Top</span>
                  </button>
                  <button type="button" className="ribbonButton" disabled={!hasModel} onClick={() => goToPresetView('front')}>
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                      <rect x="5" y="7" width="14" height="10" rx="1" />
                    </svg>
                    <span>Front</span>
                  </button>
                  <button type="button" className="ribbonButton" disabled={!hasModel} onClick={() => goToPresetView('right')}>
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                      <path d="M8 5l9 7-9 7V5z" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                    <span>Right</span>
                  </button>
                </div>
                <p className="ribbonGroupLabel">View</p>
              </div>
              <div className="ribbonDivider" aria-hidden="true" />
              <div className="ribbonGroup">
                <div className="ribbonGroupButtons">
                  <label className="ribbonSelectField">
                    <span className="chatLabel">Cursor</span>
                    <select
                      className="chatModelSelect"
                      value={cursorPreference}
                      onChange={(e) => setCursorPreference(e.target.value === 'grab' ? 'grab' : 'default')}
                    >
                      <option value="default">Arrow</option>
                      <option value="grab">Hand (grab)</option>
                    </select>
                  </label>
                </div>
                <p className="ribbonGroupLabel">Preferences</p>
              </div>
            </>
          )}

          {activeRibbonTab === 'view' && (
            <>
              <div className="ribbonGroup">
                <div className="ribbonGroupButtons">
                  <button
                    type="button"
                    className={'ribbonButton' + (sectionPlane.enabled ? ' ribbonButtonActive' : '')}
                    disabled={!hasModel}
                    onClick={toggleSection}
                  >
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                      <path d="M3 12h18M3 12l5-5M3 12l5 5" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                    <span>Section</span>
                  </button>
                  {sectionPlane.enabled && (
                    <>
                      <label className="ribbonSelectField">
                        <span className="chatLabel">Axis</span>
                        <select
                          className="toolbarSelect"
                          value={sectionPlane.axis}
                          onChange={(event) => setSectionAxis(event.target.value as SectionPlaneAxis)}
                        >
                          <option value="down">Down</option>
                          <option value="front">Front</option>
                          <option value="side">Side</option>
                        </select>
                      </label>
                      <input
                        className="toolbarSlider"
                        type="range"
                        min={0}
                        max={100}
                        value={sectionPlane.position}
                        onChange={(event) => setSectionPosition(Number(event.target.value))}
                        aria-label="Section position"
                      />
                      <button type="button" className="ribbonButton" onClick={toggleSectionFlip}>
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                          <path d="M12 3v18M7 8l-4 4 4 4M17 8l4 4-4 4" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                        <span>{sectionPlane.flipped ? 'Flipped' : 'Flip'}</span>
                      </button>
                    </>
                  )}
                </div>
                <p className="ribbonGroupLabel">Section</p>
              </div>
              <div className="ribbonDivider" aria-hidden="true" />
              <div className="ribbonGroup">
                <div className="ribbonGroupButtons">
                  <button
                    type="button"
                    className={'ribbonButton' + (rightPanelMode === 'chat' ? ' ribbonButtonActive' : '')}
                    onClick={() => setRightPanelMode(rightPanelMode === 'chat' ? 'none' : 'chat')}
                  >
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                      <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                    <span>Ask AI</span>
                  </button>
                  <button
                    type="button"
                    className={'ribbonButton' + (inspectorOpen ? ' ribbonButtonActive' : '')}
                    onClick={() => setInspectorOpen((v) => !v)}
                  >
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                      <rect x="3" y="4" width="18" height="16" rx="2" />
                      <path d="M15 4v16" />
                    </svg>
                    <span>Inspector</span>
                  </button>
                  <button
                    type="button"
                    className={'ribbonButton' + (sidebarOpen ? ' ribbonButtonActive' : '')}
                    onClick={() => setSidebarOpen((v) => !v)}
                  >
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                      <rect x="3" y="4" width="18" height="16" rx="2" />
                      <path d="M9 4v16" />
                    </svg>
                    <span>Sidebar</span>
                  </button>
                </div>
                <p className="ribbonGroupLabel">Panels</p>
              </div>
            </>
          )}

          {activeRibbonTab === 'elements' && (
            <>
              <div className="ribbonGroup">
                <div className="ribbonGroupButtons">
                  <button type="button" className="ribbonButton" disabled={selectionSize === 0} onClick={clearSelection}>
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                      <path d="M6 6l12 12M18 6L6 18" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                    <span>Clear selection</span>
                  </button>
                  <button type="button" className="ribbonButton" disabled={!hasModel} onClick={fitToSelection}>
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                      <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                    <span>Fit to selection</span>
                  </button>
                </div>
                <p className="ribbonGroupLabel">Selection ({selectionSize})</p>
              </div>
              <div className="ribbonDivider" aria-hidden="true" />
              <div className="ribbonGroup">
                <div className="ribbonGroupButtons">
                  <button type="button" className="ribbonButton" disabled={!hasModel} onClick={showAllModels}>
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                      <path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7z" strokeLinecap="round" strokeLinejoin="round" />
                      <circle cx="12" cy="12" r="3" />
                    </svg>
                    <span>Show all models</span>
                  </button>
                </div>
                <p className="ribbonGroupLabel">Visibility</p>
              </div>
            </>
          )}

          {activeRibbonTab === 'analyze' && (
            <>
              <div className="ribbonGroup">
                <div className="ribbonGroupButtons">
                  {modelList.some((m) => !m.hasAlignmentSignal) && modelList.some((m) => m.hasAlignmentSignal) && (
                    <button
                      type="button"
                      className="ribbonButton"
                      disabled={snappingHeights}
                      onClick={() => void centerUnalignedModels()}
                    >
                      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                        <path d="M12 3v4m0 10v4M3 12h4m10 0h4" strokeLinecap="round" strokeLinejoin="round" />
                        <circle cx="12" cy="12" r="3" />
                      </svg>
                      <span>Bring together</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="ribbonButton"
                    disabled={modelList.length < 2 || snappingHeights}
                    onClick={() => void snapToSameBaseHeight()}
                  >
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                      <path d="M4 20h16M8 16l4-4 4 4M12 12V4" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                    <span>Same base height</span>
                  </button>
                  <button
                    type="button"
                    className={'ribbonButton' + (alignModeUi ? ' ribbonButtonActive' : '')}
                    disabled={modelList.length < 2}
                    onClick={alignModeUi ? cancelAlignByPoints : startAlignByPoints}
                  >
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                      <circle cx="6" cy="18" r="2" />
                      <circle cx="18" cy="6" r="2" />
                      <path d="M8 16.5L16 7.5" strokeLinecap="round" />
                    </svg>
                    <span>{alignModeUi ? 'Cancel align' : 'Align by 2 points'}</span>
                  </button>
                </div>
                <p className="ribbonGroupLabel">Align</p>
              </div>
              <div className="ribbonDivider" aria-hidden="true" />
              <div className="ribbonGroup">
                <div className="ribbonGroupButtons">
                  <button type="button" className="ribbonButton" disabled={!hasModel} onClick={() => setClashPanelOpen(true)}>
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                      <path d="M12 2l3 6 6 1-4.5 4.5L17.5 20 12 17l-5.5 3 1-6.5L3 9l6-1 3-6z" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                    <span>Clash detection</span>
                  </button>
                </div>
                <p className="ribbonGroupLabel">Clash</p>
              </div>
              <div className="ribbonDivider" aria-hidden="true" />
              <div className="ribbonGroup">
                <div className="ribbonGroupButtons">
                  <button type="button" className="ribbonButton" disabled={!hasModel} onClick={openGsz}>
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                      <path d="M12 21v-7M12 14c-4 0-6-3-6-6 0-3 2-5 6-5s6 2 6 5c0 3-2 6-6 6z" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                    <span>GSZ-Prüfung</span>
                  </button>
                </div>
                <p className="ribbonGroupLabel">Bäume &amp; Grün</p>
              </div>
              <div className="ribbonDivider" aria-hidden="true" />
              <div className="ribbonGroup">
                <div className="ribbonGroupButtons">
                  <button type="button" className="ribbonButton" onClick={() => setGeoOpen(true)}>
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                      <path d="M9 4 3 6.5v13L9 17l6 3 6-2.5v-13L15 7 9 4zM9 4v13M15 7v13" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                    <span>Karte &amp; GIS</span>
                  </button>
                </div>
                <p className="ribbonGroupLabel">Geodaten</p>
              </div>
            </>
          )}

          {activeRibbonTab === 'author' && (
            <div className="ribbonGroup">
              <div className="ribbonGroupButtons">
                <button type="button" className="ribbonButton" disabled={!hasModel} onClick={openCreateTicket}>
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                    <path d="M12 5v14M5 12h14" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                  <span>New ticket</span>
                </button>
                <button
                  type="button"
                  className="ribbonButton"
                  disabled={!bcfProject || bcfProject.topics.size === 0}
                  onClick={() => void handleExportBcf()}
                >
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                    <path d="M12 3v12m0 0l-4-4m4 4l4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                  <span>Export BCF</span>
                </button>
              </div>
              <p className="ribbonGroupLabel">BCF</p>
            </div>
          )}
        </div>}
      </header>

      <div
        className="app"
        style={{
          gridTemplateColumns:
            (sidebarOpen ? sidebarWidth + 'px 6px ' : '') +
            'minmax(0, 1fr) ' +
            (inspectorOpen ? '6px ' + inspectorWidth + 'px ' : '') +
            '72px',
        }}
      >
      {sidebarOpen && (
      <>
      <aside className="sidebar" style={{ width: sidebarWidth }}>
        <div className="panel">
          <p className="label">Align models</p>

          {modelList.some((m) => !m.hasAlignmentSignal) && modelList.some((m) => m.hasAlignmentSignal) && (
            <>
              <p className="muted" style={{ marginBottom: '0.35rem' }}>
                Bring ungeoreferenced models together: model(s) marked <em>needs manual alignment</em>{' '}
                have no shared coordinate data, so they render far from the others. This centers
                them (X/Z + height) onto a model that does have real coordinates — a rough one-click
                placement, fine-tune afterwards with Align by 2 points if needed.
              </p>
              <button
                type="button"
                className="uploadButton uploadButtonPrimary"
                disabled={snappingHeights}
                onClick={() => void centerUnalignedModels()}
                style={{ marginBottom: '0.75rem' }}
              >
                {snappingHeights ? 'Working…' : 'Bring ungeoreferenced models together'}
              </button>
            </>
          )}

          <p className="muted" style={{ marginBottom: '0.35rem' }}>
            Same base height (Y): pick the correctly-placed model below, then level every other
            model so its lowest point sits at the same height — no georeferencing data needed.
          </p>
          <div className="offsetRow" style={{ marginBottom: '0.5rem' }}>
            <select
              className="chatModelSelect"
              value={heightReferenceId ?? ''}
              onChange={(e) => setHeightReferenceId(e.target.value)}
              disabled={modelList.length < 2}
              aria-label="Reference model for base height"
            >
              {modelList.map((m) => (
                <option key={m.modelId} value={m.modelId}>
                  {m.fileName}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="uploadButton uploadButtonPrimary"
              disabled={modelList.length < 2 || snappingHeights}
              onClick={() => void snapToSameBaseHeight()}
            >
              {snappingHeights ? 'Snapping…' : 'Snap to same base height'}
            </button>
          </div>

          <p className="muted" style={{ marginBottom: '0.35rem' }}>
            Exact match (recommended for the same project in IFC2X3 + IFC4): uses elements that
            exist in both files with the same GlobalId and aligns X/Y/Z to the reference model above,
            reporting the remaining error in millimetres.
          </p>
          <button
            type="button"
            className="uploadButton uploadButtonPrimary"
            disabled={modelList.length < 2 || snappingHeights}
            onClick={() => void alignBySharedElements()}
            style={{ marginBottom: '0.75rem' }}
          >
            {snappingHeights ? 'Working…' : 'Align by shared elements'}
          </button>

          <p className="muted" style={{ marginBottom: '0.35rem' }}>
            No shared elements (e.g. architecture vs. MEP from different planners): approximate
            one-click placement from overall model extents, then refine with Align by 2 points.
          </p>
          <div className="offsetRow" style={{ marginBottom: '0.75rem' }}>
            <button type="button" className="uploadButton" disabled={modelList.length < 2} onClick={() => void alignByExtents('corner')}>
              Match min corner
            </button>
            <button type="button" className="uploadButton" disabled={modelList.length < 2} onClick={() => void alignByExtents('center')}>
              Match centre + base
            </button>
          </div>

          <p className="muted" style={{ marginBottom: '0.35rem' }}>
            Full position (X/Y/Z): click a point on the correctly-placed model, then the matching
            point on the model to move — clicks snap to the nearest corner/edge automatically, so
            you don't need pixel-perfect aim. The exact offset is computed for you, no guessing.
          </p>
          {!alignModeUi && (
            <button
              type="button"
              className="uploadButton"
              disabled={modelList.length < 2}
              onClick={startAlignByPoints}
            >
              Align by 2 points
            </button>
          )}
          {alignModeUi && (
            <>
              <p className="chatHint" style={{ marginBottom: '0.5rem' }}>
                {alignModeUi === 'a'
                  ? 'Click a reference point on the correctly-placed model...'
                  : 'Now click the matching point on the model to move...'}
              </p>
              <button type="button" className="uploadButton" onClick={cancelAlignByPoints}>
                Cancel
              </button>
            </>
          )}
        </div>

        <div className="panel">
          <p className="label">Clash detection</p>
          <p className="muted" style={{ marginBottom: '0.5rem' }}>
            Run a discipline-matrix clash check across every loaded model, review results, export to BCF.
          </p>
          <button
            type="button"
            className="uploadButton uploadButtonPrimary"
            disabled={!hasModel}
            onClick={() => setClashPanelOpen(true)}
          >
            Open clash detection
          </button>
        </div>

        <div className="panel">
          <p className="label">GSZ-Prüfung Bäume &amp; Grün</p>
          <p className="muted" style={{ marginBottom: '0.5rem' }}>
            Regelbasierte Prüfung: neue/gefällte Bäume, Werkleitungen, Substrat, Bauinstallationsflächen, Schutzobjekte.
          </p>
          <button type="button" className="uploadButton uploadButtonPrimary" disabled={!hasModel} onClick={openGsz}>
            GSZ-Prüfung öffnen
          </button>
        </div>

        <div className="panel">
          <p className="label">Karte &amp; Geodaten</p>
          <p className="muted" style={{ marginBottom: '0.5rem' }}>
            Modelle an der richtigen Stelle auf der Karte, GIS-Ebenen (KML, GeoJSON, Shapefile, GeoPackage) und WMS/WFS-Dienste.
          </p>
          <button type="button" className="uploadButton uploadButtonPrimary" onClick={() => setGeoOpen(true)}>
            Karte öffnen
          </button>
        </div>

        {modelList.length > 0 && (
          <div className="panel">
            <p className="label">Models ({modelList.length})</p>
            <ul className="modelList">
              {modelList.map((model) => (
                <li key={model.modelId} className="modelRow">
                  <div className="modelRowMain">
                    <button
                      type="button"
                      className="iconButton"
                      onClick={() => toggleModelVisibility(model.modelId)}
                      aria-label={model.visible ? 'Hide model' : 'Show model'}
                      title={model.visible ? 'Hide model' : 'Show model'}
                    >
                      {model.visible ? (
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                          <path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7z" strokeLinecap="round" strokeLinejoin="round" />
                          <circle cx="12" cy="12" r="3" />
                        </svg>
                      ) : (
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                          <path d="M17.94 17.94A10.94 10.94 0 0 1 12 19c-7 0-11-7-11-7a21.6 21.6 0 0 1 5.06-5.94M9.9 4.24A10.94 10.94 0 0 1 12 5c7 0 11 7 11 7a21.6 21.6 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24" strokeLinecap="round" strokeLinejoin="round" />
                          <path d="M1 1l22 22" strokeLinecap="round" />
                        </svg>
                      )}
                    </button>
                    <span className="modelName" title={model.fileName}>
                      {model.fileName}
                    </span>
                    <span
                      className={'statusBadge' + (model.schema.recognized ? ' statusBadgeNeutral' : ' statusBadgeOpen')}
                      title={model.schema.recognized ? 'Recognized buildingSMART schema' : 'Unrecognized or missing FILE_SCHEMA'}
                    >
                      {formatSchemaLabel(model.schema)}
                    </span>
                    {!model.indexed && <span className="statusBadge statusBadgeProgress">indexing</span>}
                    {!model.hasAlignmentSignal &&
                      model.offsetX === 0 &&
                      model.offsetY === 0 &&
                      model.offsetZ === 0 &&
                      modelList.some((m) => m.modelId !== model.modelId && m.hasAlignmentSignal) && (
                        <span
                          className="statusBadge statusBadgeOpen"
                          title="This model has no shared coordinate reference with the others (no IfcMapConversion/ePSet georeferencing and no survey-scale raw coordinates), so it can't be placed automatically. It's rendering at its own local origin — use Align by 2 points or the Nudge fields below to bring it into place."
                        >
                          needs manual alignment
                        </span>
                      )}
                    <button
                      type="button"
                      className="iconButton"
                      onClick={() => void removeModel(model.modelId)}
                      aria-label="Remove model"
                      title="Remove model"
                    >
                      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                        <path d="M6 6l12 12M18 6L6 18" strokeLinecap="round" />
                      </svg>
                    </button>
                  </div>
                  <p className="modelCoordLabel" title={model.coordSystemLabel}>
                    {model.coordSystemLabel}
                  </p>
                  <div className="offsetRow">
                    <span className="offsetLabel">Nudge (m)</span>
                    <input
                      type="number"
                      className="offsetInput"
                      value={model.offsetX}
                      step={0.1}
                      aria-label="X offset (meters)"
                      onChange={(e) => updateOffsetField(model.modelId, 'offsetX', Number(e.target.value))}
                    />
                    <input
                      type="number"
                      className="offsetInput"
                      value={model.offsetY}
                      step={0.1}
                      aria-label="Y offset / height (meters)"
                      onChange={(e) => updateOffsetField(model.modelId, 'offsetY', Number(e.target.value))}
                    />
                    <input
                      type="number"
                      className="offsetInput"
                      value={model.offsetZ}
                      step={0.1}
                      aria-label="Z offset (meters)"
                      onChange={(e) => updateOffsetField(model.modelId, 'offsetZ', Number(e.target.value))}
                    />
                    <button
                      type="button"
                      className="offsetButton"
                      onClick={() => void applyManualOffset(model.modelId)}
                      title="Apply this position offset"
                    >
                      Apply
                    </button>
                    <button
                      type="button"
                      className="offsetButton"
                      onClick={() => void resetManualOffset(model.modelId)}
                      title="Reset offset to zero"
                    >
                      Reset
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}

        {topics.length > 0 && (
          <div className="panel">
            <p className="label">BCF topics ({topics.length})</p>
            <ul className="topicList">
              {topics.map((topic) => (
                <li key={topic.guid}>
                  <button
                    type="button"
                    className={'topicButton' + (activeTopicGuid === topic.guid ? ' topicButtonActive' : '')}
                    onClick={() => jumpToTopic(topic)}
                    title={topic.description || topic.title}
                  >
                    <span className="topicText">
                      <span className="topicTitle">{topic.title}</span>
                      <span className="topicType">{topic.topicType || 'Topic'}</span>
                    </span>
                    {topic.topicStatus && (
                      <span className={badgeClassForStatus(topic.topicStatus)}>{topic.topicStatus}</span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        {hasModel && (
          <HierarchyPanel
            models={modelsForPanels}
            selectedId={selectedEntityId}
            onSelect={(id) => selectEntity(id, { focusCamera: true })}
          />
        )}

        <div className="panel">
          <p className="label">Controls</p>
          <ul>
            <li>Left drag to orbit</li>
            <li>Shift, middle, or right drag to pan</li>
            <li>Scroll to zoom</li>
            <li>Click an element to select it; click empty space to clear</li>
            <li>Ctrl/Cmd + click to add/remove one element from the selection</li>
            <li>Ctrl/Cmd + drag to box-select multiple elements</li>
            <li>Drop one or more IFC or BCF files anywhere on the canvas</li>
          </ul>
          <label className="chatLabel" htmlFor="cursor-style" style={{ display: 'block', marginTop: '0.5rem' }}>
            Cursor style
          </label>
          <select
            id="cursor-style"
            className="chatModelSelect"
            style={{ width: '100%' }}
            value={cursorPreference}
            onChange={(e) => setCursorPreference(e.target.value === 'grab' ? 'grab' : 'default')}
          >
            <option value="default">Arrow</option>
            <option value="grab">Hand (grab)</option>
          </select>
        </div>
      </aside>

      <div
        className="sidebarResizeHandle"
        onMouseDown={onSidebarResizeMouseDown}
        title="Drag to resize sidebar"
      />
      </>
      )}

      <div className="centerColumn">
      <main
        className={'viewportShell' + (isDragActive ? ' dragActive' : '')}
        onDragOver={(event) => event.preventDefault()}
        onDragEnter={onDragEnter}
        onDragLeave={onDragLeave}
        onDrop={(event) => void onDrop(event)}
      >
        <canvas ref={canvasRef} className="viewport" />

        {isStreaming && (
          <div className="progressBar" role="progressbar" aria-label="Loading model">
            <div className="progressBarFill" />
          </div>
        )}

        {hasModel && (
          <div className="viewToolbar">
            <button type="button" className="toolbarButton" onClick={goHome} title="Home / fit to view">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                <path d="M3 11l9-7 9 7" strokeLinecap="round" strokeLinejoin="round" />
                <path d="M5 10v9a1 1 0 0 0 1 1h4v-6h4v6h4a1 1 0 0 0 1-1v-9" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
            <button type="button" className="toolbarButton" onClick={() => goToPresetView('top')}>Top</button>
            <button type="button" className="toolbarButton" onClick={() => goToPresetView('front')}>Front</button>
            <button type="button" className="toolbarButton" onClick={() => goToPresetView('right')}>Right</button>

            <div className="toolbarDivider" aria-hidden="true" />

            <button
              type="button"
              className={'toolbarButton' + (sectionPlane.enabled ? ' toolbarButtonActive' : '')}
              onClick={toggleSection}
            >
              Section
            </button>
            {sectionPlane.enabled && (
              <>
                <select
                  className="toolbarSelect"
                  value={sectionPlane.axis}
                  onChange={(event) => setSectionAxis(event.target.value as SectionPlaneAxis)}
                  aria-label="Section axis"
                >
                  <option value="down">Down</option>
                  <option value="front">Front</option>
                  <option value="side">Side</option>
                </select>
                <input
                  className="toolbarSlider"
                  type="range"
                  min={0}
                  max={100}
                  value={sectionPlane.position}
                  onChange={(event) => setSectionPosition(Number(event.target.value))}
                  aria-label="Section position"
                />
                <button type="button" className="toolbarButton" onClick={toggleSectionFlip}>
                  {sectionPlane.flipped ? 'Flipped' : 'Flip'}
                </button>
              </>
            )}
          </div>
        )}


        {!hasModel && !busy && (
          <div className="emptyState">
            <div className="emptyCard">
              <div className="emptyCardIcon" aria-hidden="true">
                <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                  <path d="M12 16V4M12 4l-4 4M12 4l4 4" strokeLinecap="round" strokeLinejoin="round" />
                  <path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </div>
              <p className="emptyCardTitle">AI-IFC Operator</p>
              <p className="emptyCardTagline">IFC viewer for BIM-Collab-level review, right in the browser</p>
              <div className="emptyCardDivider" />
              <button
                type="button"
                className="emptyCardButton"
                disabled={!ready || busy}
                aria-disabled={!ready || busy}
                onClick={openFilePicker}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                  <path d="M12 16V4M12 4l-4 4M12 4l4 4" strokeLinecap="round" strokeLinejoin="round" />
                  <path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                {busy ? 'Working…' : 'Add IFC file(s)'}
              </button>
              <p className="emptyCardHint">
                or drag &amp; drop <kbd>.ifc</kbd> files anywhere on this canvas — multiple models load
                together in the same scene. Once loaded, drop in a <kbd>.bcf</kbd> file to review issues.
              </p>
            </div>
          </div>
        )}
      </main>

      {rightPanelMode === 'chat' && (
        <>
          <div className="chatResizeHandle" onMouseDown={onChatResizeMouseDown} title="Drag to resize chat" />
          <div className="chatDock" style={{ height: chatHeight }}>
            <ChatPanel models={modelsForPanels} onClose={() => setRightPanelMode('none')} onApplyFilter={applyAiFilter} onGsz={gszForChat} />
          </div>
        </>
      )}
      </div>

      {inspectorOpen && (
        <div className="sidebarResizeHandle" onMouseDown={onInspectorResizeMouseDown} title="Drag to resize inspector" />
      )}

      {inspectorOpen && (
        <aside className="inspectorDock" ref={dockRef}>
          <div className="inspectorTop">
            <InspectorPanel
              ifcQuery={resolvedInspectorTarget?.ifcQuery ?? null}
              expressId={resolvedInspectorTarget?.localId ?? null}
              extraSelectedCount={Math.max(0, selectionSize - 1)}
            />
          </div>
          {gszOpen ? (
            <button type="button" className="gszDockBar" onClick={openGsz}>
              GSZ-Prüfung läuft in eigenem Fenster – hier andocken
            </button>
          ) : gszDockOpen ? (
            <>
              <div className="dockSplit" onMouseDown={onDockSplitMouseDown} title="Höhe ändern" />
              <div className="gszDock" style={{ flex: '0 0 ' + Math.round(gszDockFrac * 100) + '%' }}>
                {renderGsz('dock')}
              </div>
            </>
          ) : (
            <button type="button" className="gszDockBar" onClick={() => setGszDockOpen(true)}>
              ▴ GSZ-Prüfung Bäume &amp; Grün – aufklappen
            </button>
          )}
        </aside>
      )}

      <aside className="iconBar">
        <button
          type="button"
          className={'iconBarButton' + (rightPanelMode === 'chat' ? ' iconBarButtonActive' : '')}
          onClick={() => setRightPanelMode(rightPanelMode === 'chat' ? 'none' : 'chat')}
          title="Ask AI"
          aria-label="Toggle AI chat"
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
            <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span className="iconBarLabel">Ask AI</span>
        </button>

        <div className="iconBarDivider" aria-hidden="true" />

        <button
          type="button"
          className="iconBarButton"
          onClick={openCreateTicket}
          disabled={!hasModel}
          title="Create BCF ticket"
          aria-label="Create BCF ticket"
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
            <path d="M12 5v14M5 12h14" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span className="iconBarLabel">New ticket</span>
        </button>

        <button
          type="button"
          className="iconBarButton"
          onClick={() => void handleExportBcf()}
          disabled={!bcfProject || bcfProject.topics.size === 0}
          title="Export BCF (.bcfzip)"
          aria-label="Export BCF"
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
            <path d="M12 3v12m0 0l-4-4m4 4l4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span className="iconBarLabel">Export BCF</span>
        </button>
      </aside>

      {bcfCreateOpen && (
        <>
          <div className="modalBackdrop" onMouseDown={() => setBcfCreateOpen(false)} />
          <FloatingPanel
            defaultPosition={{ x: Math.max(20, window.innerWidth / 2 - 240), y: 50 }}
            defaultSize={{ width: 480, height: 640 }}
            minWidth={360}
            minHeight={420}
            zIndex={25}
          >
            <BcfCreatePanel
              selectedCount={selectionSize}
              snapshotDataUrl={ticketSnapshot}
              onCreate={handleCreateTicket}
              onClose={() => setBcfCreateOpen(false)}
            />
          </FloatingPanel>
        </>
      )}

      {geoOpen && (
        <FloatingPanel
          defaultPosition={{ x: Math.max(20, window.innerWidth / 2 - 400), y: 40 }}
          defaultSize={{ width: 800, height: 760 }}
          minWidth={480}
          minHeight={460}
          zIndex={26}
        >
          <GeoPanel
            models={geoModels}
            layers={geoLayers}
            onLayers={setGeoLayers}
            onSetManual={(id, m) => void setModelManualGeo(id, m)}
            onSetEpsg={(id, epsg) => void setModelEpsg(id, epsg)}
            hasManual={(id) => !!modelsRef.current.get(id)?.manualGeo}
            onClose={() => setGeoOpen(false)}
          />
        </FloatingPanel>
      )}

      {gszOpen && (
        <FloatingPanel
          defaultPosition={{ x: Math.max(20, window.innerWidth / 2 - 330), y: 50 }}
          defaultSize={{ width: 660, height: 700 }}
          minWidth={460}
          minHeight={420}
          zIndex={24}
        >
          {renderGsz('float')}
        </FloatingPanel>
      )}

      {clashPanelOpen && (
        <>
          <div className="modalBackdrop" onMouseDown={() => setClashPanelOpen(false)} />
          <FloatingPanel
            defaultPosition={{ x: Math.max(20, window.innerWidth / 2 - 280), y: 50 }}
            defaultSize={{ width: 560, height: 640 }}
            minWidth={420}
            minHeight={420}
            zIndex={25}
          >
            <ClashPanel
              running={clashRunning}
              progress={clashProgress}
              result={clashResult}
              groups={clashGroups}
              reviews={clashReviews}
              error={clashError}
              onRun={() => void runClashDetection()}
              onClose={() => setClashPanelOpen(false)}
              onSelectClash={selectClash}
              onSetReview={setClashReviewStatus}
              onExportBcf={(author) => void exportClashesToBcf(author)}
            />
          </FloatingPanel>
        </>
      )}
      </div>

      <footer className="statusBar">
        <span className="statusBarItem statusBarPrimary">
          <span
            className={'statusDot' + (busy ? ' statusDotBusy' : hasModel ? ' statusDotReady' : '')}
            aria-hidden="true"
          />
          {status}
        </span>
        <span className="statusBarDivider" aria-hidden="true" />
        <span className="statusBarItem">{modelList.length} model{modelList.length === 1 ? '' : 's'}</span>
        <span className="statusBarDivider" aria-hidden="true" />
        <span className="statusBarItem">{selectionSize} selected</span>
        <span className="statusBarSpacer" />
        <span className="statusBarItem statusBarMuted">
          <span className="statusBarWebgpuDot" aria-hidden="true" />
          WebGPU
        </span>
      </footer>
    </div>
  );
}
