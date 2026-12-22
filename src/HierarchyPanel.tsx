/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useMemo, useState } from 'react';
import type { IfcQuery } from '@ifc-lite/query';
import { IfcTypeEnumToString, type SpatialNode } from '@ifc-lite/data';

/** Elements within one IFC-type group are capped at this many rows so a
 *  storey with tens of thousands of walls doesn't stall the tree render.
 *  Grouping by type (rather than one flat cap) means a huge "Walls" group
 *  no longer crowds out a small "Spaces" group in the same storey. */
const MAX_ELEMENTS_PER_GROUP = 150;

export type HierarchyModel = {
  modelId: string;
  fileName: string;
  ifcQuery: IfcQuery | null;
  offset: number;
};

// Friendly display names for the IFC types most commonly found directly
// under a storey. Falls back to a generic "Ifc" prefix strip for anything
// not listed, so unusual/less common types still render sensibly.
const TYPE_LABELS: Record<string, string> = {
  IfcSpace: 'Rooms / Spaces',
  IfcWall: 'Walls',
  IfcWallStandardCase: 'Walls',
  IfcCurtainWall: 'Curtain Walls',
  IfcDoor: 'Doors',
  IfcWindow: 'Windows',
  IfcSlab: 'Slabs / Floors',
  IfcRoof: 'Roofs',
  IfcColumn: 'Columns',
  IfcBeam: 'Beams',
  IfcMember: 'Members',
  IfcPlate: 'Plates',
  IfcStair: 'Stairs',
  IfcStairFlight: 'Stair Flights',
  IfcRamp: 'Ramps',
  IfcRailing: 'Railings',
  IfcCovering: 'Coverings',
  IfcFurnishingElement: 'Furniture',
  IfcFlowTerminal: 'MEP Terminals',
  IfcFlowSegment: 'MEP Segments',
  IfcFlowFitting: 'MEP Fittings',
  IfcDistributionElement: 'MEP Elements',
  IfcBuildingElementProxy: 'Generic Elements',
  IfcFooting: 'Footings',
  IfcPile: 'Piles',
  IfcOpeningElement: 'Openings',
};

function humanizeIfcType(type: string): string {
  if (TYPE_LABELS[type]) return TYPE_LABELS[type];
  const stripped = type.startsWith('Ifc') ? type.slice(3) : type;
  // Insert spaces between camelCase words: "BuildingElementProxy" -> "Building Element Proxy"
  const spaced = stripped.replace(/([a-z0-9])([A-Z])/g, '$1 $2');
  return spaced.endsWith('s') ? spaced : spaced + 's';
}

function nodeLabel(node: SpatialNode): string {
  const base = node.name || IfcTypeEnumToString(node.type);
  if (node.longName && node.longName !== node.name) return base + ' — ' + node.longName;
  return base;
}

function ElementRow({
  localId,
  offset,
  depth,
  ifcQuery,
  selectedId,
  onSelect,
}: {
  localId: number;
  offset: number;
  depth: number;
  ifcQuery: IfcQuery;
  selectedId: number | null;
  onSelect: (globalId: number) => void;
}) {
  const globalId = localId + offset;
  const label = useMemo(() => {
    try {
      const entity = ifcQuery.entity(localId);
      return entity.name || entity.type || 'Element #' + localId;
    } catch {
      return 'Element #' + localId;
    }
  }, [ifcQuery, localId]);

  return (
    <button
      type="button"
      className={'treeRow treeRowLeaf' + (selectedId === globalId ? ' treeRowActive' : '')}
      style={{ paddingLeft: 14 + depth * 14 }}
      onClick={() => onSelect(globalId)}
      title={label}
    >
      {label}
    </button>
  );
}

/** One collapsible IFC-type category (e.g. "Rooms / Spaces (6)") under a
 *  spatial node, containing that type's elements. */
function TypeGroupRow({
  typeName,
  ids,
  offset,
  depth,
  ifcQuery,
  selectedId,
  onSelect,
  forceOpen,
}: {
  typeName: string;
  ids: number[];
  offset: number;
  depth: number;
  ifcQuery: IfcQuery;
  selectedId: number | null;
  onSelect: (globalId: number) => void;
  forceOpen: boolean | null;
}) {
  const [open, setOpen] = useState(forceOpen ?? ids.length <= 20);
  const shown = ids.slice(0, MAX_ELEMENTS_PER_GROUP);
  const hiddenCount = ids.length - shown.length;
  const isSpaceGroup = typeName === 'IfcSpace';

  return (
    <div>
      <div className="treeRowGroup" style={{ paddingLeft: depth * 14 }}>
        <button type="button" className="treeToggle" onClick={() => setOpen((v) => !v)} aria-label={open ? 'Collapse' : 'Expand'}>
          {open ? '▾' : '▸'}
        </button>
        <button
          type="button"
          className={'treeRow treeTypeGroup' + (isSpaceGroup ? ' treeTypeGroupRooms' : '')}
          onClick={() => setOpen((v) => !v)}
          title={typeName}
        >
          {humanizeIfcType(typeName)}
          <span className="treeTypeCount">{ids.length}</span>
        </button>
      </div>
      {open && (
        <div>
          {shown.map((id) => (
            <ElementRow
              key={id}
              localId={id}
              offset={offset}
              depth={depth + 1}
              ifcQuery={ifcQuery}
              selectedId={selectedId}
              onSelect={onSelect}
            />
          ))}
          {hiddenCount > 0 && (
            <p className="treeMoreHint" style={{ paddingLeft: 14 + (depth + 1) * 14 }}>
              +{hiddenCount} more not shown
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function SpatialNodeRow({
  node,
  offset,
  depth,
  ifcQuery,
  selectedId,
  onSelect,
  forceOpen,
}: {
  node: SpatialNode;
  offset: number;
  depth: number;
  ifcQuery: IfcQuery;
  selectedId: number | null;
  onSelect: (globalId: number) => void;
  forceOpen: boolean | null;
}) {
  const [open, setOpen] = useState(forceOpen ?? true);
  const hasChildren = node.children.length > 0 || node.elements.length > 0;
  const globalId = node.expressId + offset;
  const typeName = IfcTypeEnumToString(node.type);

  // Group this node's directly-contained elements by IFC type (Rooms/Spaces,
  // Walls, Doors, ...) instead of one flat list — this is the actual "IFC
  // schema structure" view: which object categories exist at this level.
  const groups = useMemo(() => {
    const byType = new Map<string, number[]>();
    for (const id of node.elements) {
      let type = 'Unknown';
      try {
        type = ifcQuery.entity(id).type || 'Unknown';
      } catch {
        // keep 'Unknown'
      }
      const list = byType.get(type);
      if (list) list.push(id);
      else byType.set(type, [id]);
    }
    // Rooms/Spaces first, then alphabetical by friendly label.
    return Array.from(byType.entries()).sort(([a], [b]) => {
      if (a === 'IfcSpace') return -1;
      if (b === 'IfcSpace') return 1;
      return humanizeIfcType(a).localeCompare(humanizeIfcType(b));
    });
  }, [node.elements, ifcQuery]);

  return (
    <div>
      <div className="treeRowGroup" style={{ paddingLeft: depth * 14 }}>
        {hasChildren && (
          <button
            type="button"
            className="treeToggle"
            onClick={() => setOpen((v) => !v)}
            aria-label={open ? 'Collapse' : 'Expand'}
          >
            {open ? '▾' : '▸'}
          </button>
        )}
        {!hasChildren && <span className="treeToggleSpacer" />}
        <button
          type="button"
          className={'treeRow' + (selectedId === globalId ? ' treeRowActive' : '')}
          onClick={() => onSelect(globalId)}
          title={nodeLabel(node) + ' (' + typeName + ')'}
        >
          {nodeLabel(node)}
          <span className="treeNodeType">{typeName}</span>
        </button>
      </div>

      {open && (
        <div>
          {node.children.map((child) => (
            <SpatialNodeRow
              key={child.expressId}
              node={child}
              offset={offset}
              depth={depth + 1}
              ifcQuery={ifcQuery}
              selectedId={selectedId}
              onSelect={onSelect}
              forceOpen={forceOpen}
            />
          ))}
          {groups.map(([type, ids]) => (
            <TypeGroupRow
              key={type}
              typeName={type}
              ids={ids}
              offset={offset}
              depth={depth + 1}
              ifcQuery={ifcQuery}
              selectedId={selectedId}
              onSelect={onSelect}
              forceOpen={forceOpen}
            />
          ))}
          {!hasChildren && (
            <p className="treeMoreHint" style={{ paddingLeft: 14 + (depth + 1) * 14 }}>
              No storeys or elements contained directly in this {typeName}.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function ModelGroup({
  model,
  selectedId,
  onSelect,
  forceOpen,
}: {
  model: HierarchyModel;
  selectedId: number | null;
  onSelect: (globalId: number) => void;
  forceOpen: boolean | null;
}) {
  const [open, setOpen] = useState(true);
  const project = model.ifcQuery?.hierarchy?.project ?? null;

  return (
    <div className="treeModelGroup">
      <div className="treeRowGroup">
        <button
          type="button"
          className="treeToggle"
          onClick={() => setOpen((v) => !v)}
          aria-label={open ? 'Collapse' : 'Expand'}
        >
          {open ? '▾' : '▸'}
        </button>
        <span className="treeModelName" title={model.fileName}>
          {model.fileName}
        </span>
      </div>

      {open && (
        <div>
          {!model.ifcQuery && <p className="treeMoreHint" style={{ paddingLeft: 28 }}>Indexing model structure...</p>}
          {model.ifcQuery && !project && (
            <p className="treeMoreHint" style={{ paddingLeft: 28 }}>No spatial structure found.</p>
          )}
          {model.ifcQuery && project && (
            <SpatialNodeRow
              node={project}
              offset={model.offset}
              depth={1}
              ifcQuery={model.ifcQuery}
              selectedId={selectedId}
              onSelect={onSelect}
              forceOpen={forceOpen}
            />
          )}
        </div>
      )}
    </div>
  );
}

export default function HierarchyPanel({
  models,
  selectedId,
  onSelect,
}: {
  models: HierarchyModel[];
  selectedId: number | null;
  onSelect: (globalId: number) => void;
}) {
  const [forceOpen, setForceOpen] = useState<boolean | null>(null);
  const [resetKey, setResetKey] = useState(0);

  return (
    <div className="panel">
      <div className="navigatorHeader">
        <div>
          <p className="label">Model Navigator</p>
          <p className="muted">Project → level → rooms and objects, grouped by IFC type.</p>
        </div>
        <div className="navigatorActions">
          <button
            type="button"
            className="offsetButton"
            onClick={() => {
              setForceOpen(true);
              setResetKey((k) => k + 1);
            }}
          >
            Expand all
          </button>
          <button
            type="button"
            className="offsetButton"
            onClick={() => {
              setForceOpen(false);
              setResetKey((k) => k + 1);
            }}
          >
            Collapse all
          </button>
        </div>
      </div>
      <div className="tree" key={resetKey}>
        {models.map((model) => (
          <ModelGroup key={model.modelId} model={model} selectedId={selectedId} onSelect={onSelect} forceOpen={forceOpen} />
        ))}
      </div>
    </div>
  );
}
