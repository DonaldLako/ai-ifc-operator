/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { readDocument, type DocText } from './docText.js';
import type { IfcQuery } from '@ifc-lite/query';
import {
  askWithTools,
  getProvider,
  isDesktopApp,
  PROVIDERS,
  type ChatMessage,
  type ProviderConfig,
  type ProviderId,
  type ToolDefinition,
  listLocalModels,
} from './llm.js';

const CONFIG_STORAGE_KEY = 'ifc-lite-viewer:ai-config';

const SYSTEM_PROMPT = `You are a BIM data assistant embedded in an IFC model viewer. You can both
answer questions about the currently selected IFC model AND drive the 3D
view itself, by running read-only DuckDB SQL queries against the model
through three tools:

- "query_model": run any read-only SELECT and get the rows back as text, to
  answer a factual question (counts, lists, property/quantity lookups).
- "filter_elements": run a SELECT whose FIRST column is the entities table's
  id/expressId column, to actually HIGHLIGHT those elements in the 3D
  viewer and fly the camera to them. Use this whenever the person asks to
  "show", "highlight", "select", "find", "isolate", or "filter" something
  visually, not just asks a factual question. Set isolate=true when they
  want ONLY those elements visible (hide everything else); leave it false
  to just highlight matches without hiding the rest of the model.
- "reset_view": clear any AI-driven selection/isolation and restore the
  normal view. Use this when the person asks to see everything again, clear
  the filter, or deselect.

The database has these tables (use EXACTLY these column names):
  entities(express_id, global_id, name, description, type, object_type,
           has_geometry, is_type, contained_in_storey, defined_by_type)
  properties(entity_id, pset_name, pset_global_id, prop_name, prop_type,
             value_string, value_real, value_int, value_bool)
  quantities(entity_id, qset_name, quantity_name, quantity_type, value, formula)
  relationships(...)   -- plus views walls, doors, windows, slabs, columns, beams, spaces
"type" holds IFC class names like 'IfcWall'. Examples:
  SELECT COUNT(*) FROM entities WHERE name ILIKE '%Baum NEU%'
  SELECT express_id FROM entities WHERE type = 'IfcDoor'   (for filter_elements)
If a query fails, read the error message, fix the query and try again — do not
give up after one error. If unsure about columns, run:
  SELECT table_name, column_name FROM information_schema.columns
Then write your real query. Keep all SQL read-only (SELECT only). Always
ground your final answer in the query results — don't guess at counts or
facts about the model. After calling filter_elements or reset_view, briefly
confirm in plain language what is now shown (e.g. "Highlighted 12 doors on
level 2" or "Cleared the filter — showing everything again"). Keep answers
concise and specific (use real numbers and IFC type names from the results).`;

const GSZ_PROMPT = `

For simple "how many / show me elements named X" questions across the WHOLE
project (all loaded models, not just the selected one), prefer "find_elements":
it searches name, type, description, tag, IFC class and property values of
every loaded model, returns counts per model and the most common names, and can
highlight (show=true) or isolate (isolate=true) the matches. Use SQL only for
detailed property/quantity questions on one model.

Besides SQL you have two tools for the tree / green-space review of Grün Stadt Zürich
(GSZ). They work on ALL loaded models at once, using the 3D geometry and keyword
rules (not SQL):

- "gsz_check": runs the rule-based review. Standard questions: q1 neue Bäume
  (new trees planted), q2 gefällte Bäume (trees removed), q3 bestehende
  Werkleitungen unterhalb/innerhalb von Baumgruben, q4 neue Werkleitungen im
  Nahbereich von Bäumen, q5 ausreichend Substrat/Erweiterungen, q6 GSZ-Flächen
  als Bauinstallationsflächen, q7 Naturschutz-/Landschaftsschutzobjekte
  tangiert, q8 ökologisch wertvolle Flächen tangiert, q9 GDP-Objekte tangiert.
  Use it for any such question instead of writing SQL. Pass questions:["q4"] for
  one, or ["all"]. Set "highlight" to a question id (e.g. "q3") to show the
  offending elements in 3D.
- "gsz_inventory": lists IFC classes and the most common element names per model;
  use it to see how things are named when a category comes back empty.

RULES FROM DOCUMENTS. When the person attaches a document (guideline, Merkblatt,
Pflichtenheft, ...) and wants rules derived from it: read it, pick the concrete,
checkable requirements, and add them ALL in one call of "set_custom_rules". Then
answer with (1) the rules you added, each with its source section, and (2) the
requirements you could NOT turn into a check (and why: e.g. needs data that a
3D model does not contain, or heights/ages/species lists). Never invent
requirements that are not in the document. Distances are in metres and are
measured in plan view (no heights). Rule format:
  {"title":"...", "source":"document, section", "kind":"distance"|"overlap"|"count"|"attribute",
   "a":COND, "b":COND, "distance":2.5, "key":"regex property name", "value":"regex"}
  - distance: violation if an a-element is closer than "distance" m to a b-element
  - overlap: violation if an a-element overlaps a b-element
  - count: counts a-elements; attribute: violation if an a-element lacks property "key"
COND is one of: {"cat":"tree_new"}  {"text":["regex",...]} (matches name, type,
description, tag and property values, case-insensitive)  {"ifc":["IfcWall"]}
{"prop":{"key":"regex","value":"regex"}}  {"role":"project"|"context"}
{"not":COND}  {"any":[COND,...]}  {"all":[COND,...]}.
Ready-made category ids for {"cat":...}: tree_all, tree_new, tree_remove,
tree_existing, tree_pit, substrate, utility_all, utility_existing, utility_new,
gsz_area, bif, protect_nature, eco_valuable, gdp. Prefer these; use "text" for
anything else, and look at "gsz_inventory" first if you do not know how
elements are named.

HIDING / ISOLATING by name or class ("Blende alle anderen Objekte aus ausser X",
"zeige nur X"): call "find_elements" with text=X (or ifc_class), show=true,
isolate=true. If a tool returns an error, say so honestly and fix the call —
never claim that something worked when a tool failed.

Answer in the person's language (usually German). Quote the numbers from the
tool result, and always mention the relevant notes/assumptions (e.g. trees
classified by keywords, an assumed root radius, status "Offen" = category not
recognised and the rules need adapting). Never invent results.`;

/** Short add-on for slow local models: the long GSZ/rules text is only sent when needed. */
const SHORT_ADDON = `

For "how many / show me / hide everything except" questions across the WHOLE
project, call "find_elements" (text=..., show=true; isolate=true to hide all
other elements). Use SQL only for detailed property questions on one model. If a
tool returns an error, say so honestly and fix the call. Answer in the person's
language and quote real numbers from the tool results.`;

type ToolLogEntry = { name: string; input: Record<string, unknown>; output?: string; error?: string };
type ChatEntry = {
  role: 'user' | 'assistant';
  text: string;
  /** What is actually sent to the model (includes an attached document); defaults to `text`. */
  content?: string;
  attachment?: string;
  tools?: ToolLogEntry[];
};

export type ChatModel = {
  modelId: string;
  fileName: string;
  ifcQuery: IfcQuery | null;
  /** Federation offset: added to entities.id values from this model's own
   *  SQL results to get the GLOBAL expressId the renderer/selection use. */
  offset: number;
};

/** What the person has entered for one provider. Each provider keeps its own
 *  key/model/URL, so switching back and forth never loses anything. */
type Slot = { apiKey: string; model: string; baseUrl: string };
type StoredConfig = { provider: ProviderId; slots: Partial<Record<ProviderId, Slot>> };

function loadStoredConfig(): StoredConfig {
  try {
    const raw = localStorage.getItem(CONFIG_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<StoredConfig>;
      if (parsed && parsed.provider) return { provider: parsed.provider, slots: parsed.slots ?? {} };
    }
    // Carry over the key/model saved by the Anthropic-only version.
    const legacyKey = localStorage.getItem('ifc-lite-viewer:anthropic-api-key');
    if (legacyKey) {
      return {
        provider: 'anthropic',
        slots: {
          anthropic: {
            apiKey: legacyKey,
            model: localStorage.getItem('ifc-lite-viewer:anthropic-model') ?? '',
            baseUrl: '',
          },
        },
      };
    }
  } catch {
    // fall through to defaults
  }
  return { provider: 'anthropic', slots: {} };
}

function slotFor(stored: StoredConfig, id: ProviderId): Slot {
  const preset = getProvider(id);
  const slot = stored.slots[id];
  return {
    apiKey: slot?.apiKey ?? '',
    model: slot?.model || preset.defaultModel,
    baseUrl: slot?.baseUrl || preset.baseUrl,
  };
}

export default function ChatPanel({
  models,
  onClose,
  onApplyFilter,
  onGsz,
}: {
  models: ChatModel[];
  onClose: () => void;
  /** Applies (or clears, with an empty array + isolate:false) an AI-driven
   *  selection/isolation in the 3D viewer. GLOBAL expressIds only. */
  onApplyFilter: (globalIds: number[], options: { isolate: boolean }) => void;
  /** GSZ rule check / inventory, implemented by the app. */
  onGsz?: (req: {
    action: 'check' | 'inventory' | 'find' | 'rules';
    rules?: unknown;
    replace?: boolean;
    questions?: string[];
    highlight?: string;
    text?: string;
    ifcClass?: string;
    show?: boolean;
    isolate?: boolean;
  }) => Promise<string>;
}) {
  const [stored, setStored] = useState(loadStoredConfig);
  const provider = stored.provider;
  const preset = getProvider(provider);
  const slot = slotFor(stored, provider);
  const [showSettings, setShowSettings] = useState(() => {
    const initial = loadStoredConfig();
    return getProvider(initial.provider).keyRequired && slotFor(initial, initial.provider).apiKey === '';
  });

  const switchProvider = useCallback((id: ProviderId) => {
    setStored((prev) => ({ ...prev, provider: id }));
    setError(null);
    setShowSettings(getProvider(id).keyRequired && !(stored.slots[id]?.apiKey));
  }, [stored.slots]);

  const updateSlot = useCallback((patch: Partial<Slot>) => {
    setStored((prev) => ({
      ...prev,
      slots: { ...prev.slots, [prev.provider]: { ...slotFor(prev, prev.provider), ...patch } },
    }));
  }, []);
  const [local, setLocal] = useState<{ status: 'idle' | 'checking' | 'ok' | 'down'; models: string[] }>({
    status: 'idle',
    models: [],
  });
  const refreshLocal = useCallback(async () => {
    setLocal((l) => ({ ...l, status: 'checking' }));
    try {
      const names = await listLocalModels(slot.baseUrl);
      setLocal({ status: 'ok', models: names });
    } catch {
      setLocal({ status: 'down', models: [] });
    }
  }, [slot.baseUrl]);
  useEffect(() => {
    if (provider === 'ollama') void refreshLocal();
  }, [provider, refreshLocal]);
  useEffect(() => {
    if (provider === 'ollama' && local.status === 'ok' && local.models.length > 0 && !local.models.includes(slot.model)) {
      updateSlot({ model: local.models[0] });
    }
  }, [provider, local, slot.model, updateSlot]);

  const [entries, setEntries] = useState<ChatEntry[]>([]);
  const [doc, setDoc] = useState<DocText | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [targetModelId, setTargetModelId] = useState<string | null>(models[0]?.modelId ?? null);

  useEffect(() => {
    if (models.length === 0) {
      setTargetModelId(null);
      return;
    }
    if (!targetModelId || !models.some((m) => m.modelId === targetModelId)) {
      setTargetModelId(models[models.length - 1].modelId);
    }
  }, [models, targetModelId]);

  const targetModel = useMemo(
    () => models.find((m) => m.modelId === targetModelId) ?? null,
    [models, targetModelId],
  );

  useEffect(() => {
    try {
      localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(stored));
    } catch {
      // ignore storage failures (e.g. private browsing)
    }
  }, [stored]);

  const runTool = useCallback(
    async (name: string, rawInput: Record<string, unknown>): Promise<string> => {
      if (name === 'reset_view') {
        onApplyFilter([], { isolate: false });
        return 'View reset: AI selection cleared, all models restored to their normal visibility.';
      }

      if (name === 'set_custom_rules') {
        if (!onGsz) throw new Error('Rules are not available.');
        return onGsz({ action: 'rules', rules: rawInput.rules, replace: rawInput.replace === true });
      }

      if (name === 'find_elements') {
        if (!onGsz) throw new Error('Search is not available.');
        return onGsz({
          action: 'find',
          text: typeof rawInput.text === 'string' ? rawInput.text : undefined,
          ifcClass: typeof rawInput.ifc_class === 'string' ? rawInput.ifc_class : undefined,
          show: rawInput.show === true,
          isolate: rawInput.isolate === true,
        });
      }

      if (name === 'gsz_check' || name === 'gsz_inventory') {
        if (!onGsz) throw new Error('GSZ check is not available.');
        const qs = Array.isArray(rawInput.questions) ? rawInput.questions.map(String) : undefined;
        return onGsz({
          action: name === 'gsz_check' ? 'check' : 'inventory',
          questions: qs,
          highlight: typeof rawInput.highlight === 'string' ? rawInput.highlight : undefined,
        });
      }

      if (name === 'query_model' || name === 'filter_elements') {
        if (!targetModel?.ifcQuery) throw new Error('No model is indexed yet — pick an indexed model above.');
        const sql = String(rawInput.sql ?? '');
        const result = await targetModel.ifcQuery.sql(sql);

        if (name === 'query_model') {
          const rows = result.rows.slice(0, 50);
          return JSON.stringify({ columns: result.columns, rows, truncated: result.rows.length > 50 });
        }

        // filter_elements: first column of every row is a LOCAL expressId —
        // add this model's federation offset to get the renderer's global id.
        const globalIds = result.rows
          .map((row) => Number(row[0]))
          .filter((n) => Number.isFinite(n))
          .map((localId) => localId + targetModel.offset);
        const isolate = rawInput.isolate !== false;
        onApplyFilter(globalIds, { isolate });
        return JSON.stringify({ matched: globalIds.length, isolate });
      }

      throw new Error('Unknown tool: ' + name);
    },
    [targetModel, onApplyFilter, onGsz],
  );

  const send = useCallback(async () => {
    const question = input.trim();
    if (!question || busy) return;
    if (preset.keyRequired && !slot.apiKey) {
      setShowSettings(true);
      setError('Add your ' + preset.label + ' API key first.');
      return;
    }
    if (!slot.model.trim() || !slot.baseUrl.trim()) {
      setShowSettings(true);
      setError('Enter a model name' + (preset.editableBaseUrl ? ' and server URL' : '') + ' first.');
      return;
    }
    if (!targetModel?.ifcQuery) {
      setError('Pick an indexed model above — the assistant needs one to query.');
      return;
    }

    setError(null);
    setInput('');
    const attached = doc;
    setDoc(null);
    const content = attached
      ? '[Angehängtes Dokument: ' + attached.name + ']\n<<<DOKUMENT\n' + attached.text + '\nDOKUMENT>>>\n\n' + question
      : question;
    const nextEntries: ChatEntry[] = [...entries, { role: 'user', text: question, content, attachment: attached?.name }];
    setEntries(nextEntries);
    setBusy(true);

    try {
      const messages: ChatMessage[] = nextEntries.map((entry) => ({
        role: entry.role,
        content: entry.content ?? entry.text,
      }));
      const log: ToolLogEntry[] = [];
      const loggedRunTool = async (name: string, input: Record<string, unknown>): Promise<string> => {
        try {
          const out = await runTool(name, input);
          log.push({ name, input, output: out.slice(0, 700) });
          return out;
        } catch (e) {
          log.push({ name, input, error: e instanceof Error ? e.message : String(e) });
          throw e;
        }
      };

      // Slow local models (CPU) get a short prompt unless the question needs the GSZ/rules tools.
      const compact = provider === 'ollama' && !attached && !/gsz|prüf|pruef|baum|bäume|baeume|leitung|substrat|fäll|faell|schutz|regel|bauinstallation|denkmal/i.test(question);
      const config: ProviderConfig = {
        provider,
        apiKey: slot.apiKey,
        model: slot.model.trim(),
        baseUrl: slot.baseUrl.trim(),
      };
      const answer = await askWithTools({
        config,
        system: SYSTEM_PROMPT + (onGsz ? (compact ? SHORT_ADDON : GSZ_PROMPT) : ''),
        tools: ([
          {
            name: 'query_model',
            description:
              'Run a read-only DuckDB SELECT query against the currently selected IFC model (tables: entities, properties, quantities, relationships) to answer a factual question. Does not change the 3D view.',
            input_schema: {
              type: 'object',
              properties: { sql: { type: 'string', description: 'A DuckDB SQL SELECT statement.' } },
              required: ['sql'],
            },
          },
          {
            name: 'filter_elements',
            description:
              'Run a DuckDB SELECT whose first column is entities.express_id, then highlight those elements in the 3D viewer and fly the camera to them. Use for "show/highlight/select/find/isolate/filter" requests.',
            input_schema: {
              type: 'object',
              properties: {
                sql: {
                  type: 'string',
                  description: "A DuckDB SQL SELECT whose first column is entities.express_id, e.g. SELECT express_id FROM entities WHERE name ILIKE '%Baum NEU%'",
                },
                isolate: {
                  type: 'boolean',
                  description: 'true (default) hides every other element so only matches are visible; false just highlights matches.',
                },
              },
              required: ['sql'],
            },
          },
          ...(onGsz
            ? [
                {
                  name: 'set_custom_rules',
                  description:
                    'Add check rules derived from a document and run them on all loaded models. Each rule: {title, source, kind: distance|overlap|count|attribute, a: COND, b: COND (distance/overlap), distance (metres), key/value (attribute)}. COND: {cat}, {text:[regex]}, {ifc:[class]}, {prop:{key,value}}, {role}, {not}, {any:[]}, {all:[]}. Returns per-rule results or validation errors.',
                  input_schema: {
                    type: 'object' as const,
                    properties: {
                      rules: { type: 'array', items: { type: 'object' }, description: 'The rules to add.' },
                      replace: { type: 'boolean', description: 'true = replace all existing custom rules instead of adding.' },
                    },
                    required: ['rules'],
                  },
                },
                {
                  name: 'find_elements',
                  description:
                    'Search ALL loaded models for elements whose name/type/description/tag/IFC class/property values contain the text. Returns total, counts per model and most common names. Set show=true to highlight the matches in 3D (isolate=true to hide everything else).',
                  input_schema: {
                    type: 'object' as const,
                    properties: {
                      text: { type: 'string', description: 'Case-insensitive text to look for, e.g. "Baum NEU" or "Rottanne".' },
                      ifc_class: { type: 'string', description: 'Optional exact IFC class, e.g. "IfcGeographicElement".' },
                      show: { type: 'boolean', description: 'Highlight the matches in the 3D view.' },
                      isolate: { type: 'boolean', description: 'With show=true: hide all other elements.' },
                    },
                  },
                },
                {
                  name: 'gsz_check',
                  description:
                    'Run the GSZ tree/green review (rule-based, on all loaded models) for the standard questions q1..q9, or "all". Returns status, result and details per question; optionally highlights the offending elements of one question in 3D.',
                  input_schema: {
                    type: 'object' as const,
                    properties: {
                      questions: { type: 'array', items: { type: 'string' }, description: 'e.g. ["q3"] or ["all"]' },
                      highlight: { type: 'string', description: 'question id whose findings should be highlighted in 3D, e.g. "q4"' },
                    },
                  },
                },
                {
                  name: 'gsz_inventory',
                  description: 'List IFC classes and most common element names per loaded model, to see how things are named.',
                  input_schema: { type: 'object' as const, properties: {} },
                },
              ]
            : []),
          {
            name: 'reset_view',
            description: 'Clear any AI-driven highlight/isolation and restore the normal view.',
            input_schema: { type: 'object', properties: {} },
          },
        ] as ToolDefinition[]).filter((t) => !compact || t.name === 'query_model' || t.name === 'filter_elements' || t.name === 'find_elements' || t.name === 'reset_view'),
        messages,
        runTool: loggedRunTool,
      });

      setEntries((prev) => [...prev, { role: 'assistant', text: answer, tools: log }]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong asking the AI.');
    } finally {
      setBusy(false);
    }
  }, [busy, entries, input, preset, provider, runTool, slot, targetModel]);

  return (
    <aside className="chatPanel">
      <div className="chatHeader">
        <div>
          <p className="label">AI chat</p>
          {models.length > 0 ? (
            <select
              className="chatModelSelect"
              value={targetModelId ?? ''}
              onChange={(event) => setTargetModelId(event.target.value)}
              aria-label="Model to query"
            >
              {models.map((m) => (
                <option key={m.modelId} value={m.modelId}>
                  {m.fileName}
                  {m.ifcQuery ? '' : ' (indexing…)'}
                </option>
              ))}
            </select>
          ) : (
            <p className="chatSubtitle">No model loaded yet</p>
          )}
        </div>
        <div className="chatHeaderActions">
          <button
            type="button"
            className="iconButton"
            onClick={() => setShowSettings((v) => !v)}
            aria-label="Chat settings"
            title="Chat settings"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
            </svg>
          </button>
          <button type="button" className="iconButton" onClick={onClose} aria-label="Close chat">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
              <path d="M6 6l12 12M18 6L6 18" strokeLinecap="round" />
            </svg>
          </button>
        </div>
      </div>

      <div className="chatProviderRow">
        <select
          className="chatModelSelect"
          value={provider}
          onChange={(event) => switchProvider(event.target.value as ProviderId)}
          aria-label="AI provider"
        >
          {PROVIDERS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
        {provider === 'ollama' && local.status === 'ok' && local.models.length > 0 ? (
          <select
            className="chatModelSelect"
            value={slot.model}
            onChange={(event) => updateSlot({ model: event.target.value })}
            aria-label="Installed local model"
          >
            {local.models.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        ) : (
        <input
          className="chatInput"
          list="ai-model-suggestions"
          value={slot.model}
          onChange={(event) => updateSlot({ model: event.target.value })}
          placeholder="model name"
          aria-label="AI model"
          spellCheck={false}
        />
        )}
        <datalist id="ai-model-suggestions">
          {preset.models.map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
      </div>

      {provider === 'ollama' && local.status === 'down' && (
        <div className="chatHint" style={{ margin: '0 0.75rem 0.5rem' }}>
          <strong>No local AI server found</strong> at {slot.baseUrl}. Install Ollama from ollama.com/download,
          start it (<code>ollama serve</code>), then download a model, e.g. <code>ollama pull qwen2.5:7b</code>.{' '}
          <button type="button" className="uploadButton" onClick={() => void refreshLocal()}>Check again</button>
        </div>
      )}
      {provider === 'ollama' && local.status === 'ok' && local.models.length === 0 && (
        <div className="chatHint" style={{ margin: '0 0 0.5rem' }}>
          Server is running but has no models. Run <code>ollama pull qwen2.5:7b</code> in the Terminal, then{' '}
          <button type="button" className="uploadButton" onClick={() => void refreshLocal()}>Refresh</button>
        </div>
      )}
      {provider === 'ollama' && local.status === 'ok' && local.models.length > 0 && (
        <div className="chatHint" style={{ margin: '0 0 0.5rem' }}>
          Local server running — {local.models.length} model(s) installed.{' '}
          <button type="button" className="uploadButton" onClick={() => void refreshLocal()}>Refresh</button>
        </div>
      )}

      {showSettings && (
        <div className="chatSettings">
          <label className="chatLabel" htmlFor="ai-key">
            {preset.label} API key
          </label>
          <input
            id="ai-key"
            type="password"
            className="chatInput"
            placeholder={preset.keyPlaceholder}
            value={slot.apiKey}
            onChange={(event) => updateSlot({ apiKey: event.target.value })}
            autoComplete="off"
          />
          {preset.editableBaseUrl && (
            <>
              <label className="chatLabel" htmlFor="ai-base-url">
                Server URL (OpenAI-compatible)
              </label>
              <input
                id="ai-base-url"
                type="text"
                className="chatInput"
                value={slot.baseUrl}
                onChange={(event) => updateSlot({ baseUrl: event.target.value })}
                spellCheck={false}
              />
            </>
          )}
          <p className="chatHint">
            {preset.keyUrl && (
              <>
                <a href={preset.keyUrl} target="_blank" rel="noreferrer">
                  Get a {preset.label.split(' (')[0]} key
                </a>
                {' · '}
              </>
            )}
            Stored only {isDesktopApp ? 'on this computer' : 'in this browser'}; sent straight to{' '}
            {(() => {
              try {
                return new URL(slot.baseUrl).host;
              } catch {
                return 'the provider';
              }
            })()}
            , never through any server of ours.
            {!isDesktopApp && provider !== 'anthropic' && provider !== 'openai' && provider !== 'openrouter' && provider !== 'google' && (
              <> If this provider blocks browser requests, use the desktop app.</>
            )}
          </p>
        </div>
      )}

      <div className="chatMessages">
        {entries.length === 0 && !error && (
          <p className="chatEmpty">
            Ask a question ("how many walls are on level 2") or give a filter command ("show only
            the fire doors", "isolate everything on storey S0211", "clear the filter") — the AI
            queries the selected model above and can highlight or isolate matches in the 3D view.
          </p>
        )}
        {entries.map((entry, index) => (
          <div key={index} className={'chatBubble chatBubble' + (entry.role === 'user' ? 'User' : 'Assistant')}>
            {entry.attachment && <div className="chatHint">📎 {entry.attachment}</div>}
            {entry.text}
            {entry.tools && entry.tools.length > 0 && (
              <details className="chatToolLog">
                <summary>
                  Werkzeug-Aufrufe ({entry.tools.length}){entry.tools.some((t) => t.error) ? ' – mit Fehler' : ''}
                </summary>
                {entry.tools.map((t, i) => (
                  <div key={i} className="chatToolLogRow">
                    <strong>{t.name}</strong> {JSON.stringify(t.input).slice(0, 300)}
                    <br />
                    <span className={t.error ? 'chatError' : 'chatSubtitle'}>{t.error ? 'Fehler: ' + t.error : t.output}</span>
                  </div>
                ))}
              </details>
            )}
          </div>
        ))}
        {busy && <div className="chatBubble chatBubbleAssistant chatBubblePending">{provider === 'ollama' ? 'Lokales Modell rechnet … (auf dem Prozessor kann das mehrere Minuten dauern)' : 'Querying the model…'}</div>}
        {error && <div className="chatError">{error}</div>}
      </div>

      {doc && (
        <div className="chatHint" style={{ margin: '0 0.75rem' }}>
          📎 {doc.name} ({doc.chars.toLocaleString('de-CH')} Zeichen){doc.truncated ? ' – gekürzt auf ' + doc.text.length.toLocaleString('de-CH') + ' Zeichen' : ''}{' '}
          <button type="button" className="uploadButton" onClick={() => setDoc(null)}>entfernen</button>
          {doc.text.length > 8000 && provider === 'ollama' && (
            <div>Hinweis: Lokale Modelle brauchen für längere Dokumente einen grösseren Kontext (siehe Anleitung, OLLAMA_CONTEXT_LENGTH).</div>
          )}
        </div>
      )}

      <form
        className="chatComposer"
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        <input
          ref={fileInput}
          type="file"
          accept=".pdf,.docx,.txt,.md,.csv,.json"
          style={{ display: 'none' }}
          onChange={async (event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (!file) return;
            try {
              setError(null);
              setDoc(await readDocument(file));
            } catch (e) {
              setError(e instanceof Error ? e.message : 'Dokument konnte nicht gelesen werden.');
            }
          }}
        />
        <button
          type="button"
          className="uploadButton"
          onClick={() => fileInput.current?.click()}
          disabled={busy}
          title="Dokument anhängen (PDF, Word, Text)"
        >
          📎
        </button>
        <input
          type="text"
          className="chatInput"
          placeholder="Ask about the model..."
          value={input}
          onChange={(event) => setInput(event.target.value)}
          disabled={busy}
        />
        <button type="submit" className="uploadButton uploadButtonPrimary chatSendButton" disabled={busy || !input.trim()}>
          Send
        </button>
      </form>
    </aside>
  );
}
