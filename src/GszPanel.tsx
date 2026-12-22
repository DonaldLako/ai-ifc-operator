import { useMemo, useState } from 'react';
import type { CategoryRule, CheckParams, CheckResult, CustomRule, Role, Status } from './rules/types.js';
import type { GszQuestion } from './rules/questions.js';
import GszQuestionEditor from './GszQuestionEditor.js';

export type GszModel = { modelId: string; fileName: string; role: Role };
export type GszInventory = { modelName: string; classes: { ifcClass: string; count: number; names: string[] }[] }[];

const STATUS_LABEL: Record<Status, string> = { ok: 'OK', warn: 'Prüfen', info: 'Info', unknown: 'Offen' };
const statusClass = (s: Status | undefined) =>
  s === 'ok' ? 'statusBadge statusBadgeResolved' : s === 'warn' ? 'statusBadge statusBadgeProgress' : s === 'unknown' ? 'statusBadge statusBadgeOpen' : 'statusBadge statusBadgeNeutral';

const PARAM_FIELDS: { key: keyof CheckParams; label: string; unit: string }[] = [
  { key: 'treeRootRadius', label: 'Wurzelbereich ohne Baumgrube (Radius)', unit: 'm' },
  { key: 'utilityBuffer', label: 'Nahbereich neue Werkleitungen', unit: 'm' },
  { key: 'substrateMinPerTree', label: 'Soll-Substrat pro neuem Baum', unit: 'm³' },
  { key: 'protectBuffer', label: 'Puffer um Schutzobjekte', unit: 'm' },
  { key: 'treeMergeDistance', label: 'Baum-Teile zusammenlegen (Abstand, 0 = aus)', unit: 'm' },
];

function ResultRow({ r, onHighlight }: { r: CheckResult; onHighlight: (ids: number[], isolate: boolean) => void }) {
  const [open, setOpen] = useState(false);
  const allIds = useMemo(() => Array.from(new Set(r.items.flatMap((i) => i.ids))), [r]);
  return (
    <div className="clashGroup">
      <button type="button" className="clashGroupHeader" onClick={() => setOpen((v) => !v)}>
        <span className="treeToggle">{open ? '▾' : '▸'}</span>
        <span className={statusClass(r.status)}>{STATUS_LABEL[r.status]}</span>
        <span className="clashGroupTitle">
          <strong>{r.question}</strong>
          <br />
          <span className="chatSubtitle">{r.headline}</span>
        </span>
      </button>
      {open && (
        <div className="clashMemberList">
          {allIds.length > 0 && (
            <div className="offsetRow" style={{ marginBottom: '0.4rem' }}>
              <button type="button" className="uploadButton" onClick={() => onHighlight(allIds, false)}>Alle markieren</button>
              <button type="button" className="uploadButton" onClick={() => onHighlight(allIds, true)}>Nur diese zeigen</button>
            </div>
          )}
          {r.items.map((it, i) => (
            <button key={i} type="button" className="treeRow clashMemberButton" onClick={() => onHighlight(it.ids, false)} title="In 3D zeigen">
              <span className={statusClass(it.status)}>{it.status ? STATUS_LABEL[it.status] : ''}</span>
              <span className="clashMemberNames">{it.label}</span>
            </button>
          ))}
          {r.notes.map((n, i) => (
            <p key={i} className="chatHint" style={{ marginTop: '0.4rem' }}>{n}</p>
          ))}
        </div>
      )}
    </div>
  );
}

export default function GszPanel(props: {
  models: GszModel[];
  onRole: (modelId: string, role: Role) => void;
  rulesText: string;
  onRulesText: (t: string) => void;
  rulesError: string | null;
  onResetRules: () => void;
  params: CheckParams;
  onParams: (p: CheckParams) => void;
  running: boolean;
  progress: string;
  results: CheckResult[];
  counts: { rule: CategoryRule; count: number }[];
  classificationErrors: string[];
  inventory: GszInventory | null;
  questions: GszQuestion[];
  categories: { id: string; label: string }[];
  onToggle: (id: string, on: boolean) => void;
  onAll: (on: boolean) => void;
  onRename: (id: string, title: string) => void;
  onSaveCustom: (rule: CustomRule) => void;
  onDeleteCustom: (id: string) => void;
  onRun: () => void;
  onInventory: () => void;
  onHighlight: (ids: number[], isolate: boolean) => void;
  onExport: () => void;
  onClose?: () => void;
  /** Im Inspector eingebettet (Standard) statt als eigenes Fenster. */
  embedded?: boolean;
  onCollapse?: () => void;
  onPopOut?: () => void;
  onDock?: () => void;
}) {
  const [tab, setTab] = useState<'questions' | 'check' | 'setup' | 'rules' | 'inventory'>('questions');
  const [editing, setEditing] = useState<string | null>(null); // 'new' | Regel-ID
  const [renaming, setRenaming] = useState<string | null>(null);
  const selected = props.questions.filter((q) => q.enabled).length;
  const tabs: [typeof tab, string][] = [
    ['questions', 'Fragen (' + selected + '/' + props.questions.length + ')'],
    ['check', 'Ergebnisse' + (props.results.length ? ' (' + props.results.length + ')' : '')],
    ['setup', 'Modelle & Parameter'],
    ['rules', 'Regeln'],
    ['inventory', 'Inventar'],
  ];
  const run = () => { setTab('check'); props.onRun(); };
  return (
    <aside className="chatPanel gszPanel">
      <div className="chatHeader">
        <div>
          <p className="label">GSZ-Prüfung Bäume &amp; Grünelemente</p>
          <p className="chatSubtitle">Regelbasiert, gerechnet auf der 3D-Geometrie</p>
        </div>
        <div className="chatHeaderActions">
          {props.onPopOut && <button type="button" className="iconButton" onClick={props.onPopOut} aria-label="Eigenes Fenster" title="In eigenem Fenster öffnen">⧉</button>}
          {props.onDock && <button type="button" className="iconButton" onClick={props.onDock} aria-label="Im Inspector andocken" title="Im Inspector andocken">⇲</button>}
          {props.onCollapse && <button type="button" className="iconButton" onClick={props.onCollapse} aria-label="Einklappen" title="Einklappen">▾</button>}
          {props.onClose && <button type="button" className="iconButton" onClick={props.onClose} aria-label="Schliessen">✕</button>}
        </div>
      </div>
      <div className="chatProviderRow" style={{ gap: '0.25rem' }}>
        {tabs.map(([k, l]) => (
          <button key={k} type="button" className={'uploadButton' + (tab === k ? ' uploadButtonPrimary' : '')} onClick={() => { setTab(k); if (k === 'inventory' && !props.inventory) props.onInventory(); }}>
            {l}
          </button>
        ))}
      </div>

      <div className="chatMessages">
        {tab === 'questions' && (
          <>
            <p className="chatHint">
              Haken setzen, was für dieses Projekt relevant ist. Geprüft werden nur die gewählten Fragen. Den Text der Standardfragen kannst du anpassen, eigene Fragen frei ergänzen.
            </p>
            <div className="offsetRow">
              <button type="button" className="uploadButton uploadButtonPrimary" disabled={props.running || props.models.length === 0 || selected === 0} onClick={run}>
                {props.running ? 'Prüfe…' : selected + ' Frage' + (selected === 1 ? '' : 'n') + ' prüfen'}
              </button>
              <button type="button" className="uploadButton" onClick={() => props.onAll(true)}>Alle wählen</button>
              <button type="button" className="uploadButton" onClick={() => props.onAll(false)}>Keine</button>
              <button type="button" className="uploadButton" onClick={() => setEditing('new')}>+ Neue Frage</button>
            </div>
            {props.models.length === 0 && <p className="chatEmpty">Zuerst IFC-Modelle laden.</p>}
            {editing === 'new' && (
              <GszQuestionEditor
                initial={null}
                categories={props.categories}
                onSave={(r) => { props.onSaveCustom(r); setEditing(null); }}
                onCancel={() => setEditing(null)}
              />
            )}
            {props.questions.map((q) =>
              editing === q.id && q.rule ? (
                <GszQuestionEditor
                  key={q.id}
                  initial={q.rule}
                  categories={props.categories}
                  onSave={(r) => { props.onSaveCustom(r); setEditing(null); }}
                  onCancel={() => setEditing(null)}
                />
              ) : (
                <div className="geoLayerRow" key={q.id} style={{ opacity: q.enabled ? 1 : 0.6 }}>
                  <div className="geoModelHead" style={{ alignItems: 'flex-start' }}>
                    <input type="checkbox" checked={q.enabled} onChange={(e) => props.onToggle(q.id, e.target.checked)} title="Für dieses Projekt prüfen" style={{ marginTop: '0.2rem' }} />
                    {renaming === q.id ? (
                      <input
                        className="chatInput"
                        autoFocus
                        defaultValue={q.title}
                        onBlur={(e) => { props.onRename(q.id, e.target.value.trim()); setRenaming(null); }}
                        onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setRenaming(null); }}
                      />
                    ) : (
                      <span style={{ flex: 1, minWidth: 0, whiteSpace: 'normal', fontSize: '0.82rem', lineHeight: 1.35 }}>{q.title}</span>
                    )}
                    <span className="statusBadge statusBadgeNeutral">{q.kind === 'builtin' ? q.id.toUpperCase() : 'Eigene'}</span>
                    <button type="button" className="iconButton" title="Bearbeiten" aria-label="Bearbeiten" onClick={() => (q.kind === 'custom' ? setEditing(q.id) : setRenaming(q.id))}>✎</button>
                    {q.kind === 'custom' && <button type="button" className="iconButton" title="Löschen" aria-label="Löschen" onClick={() => props.onDeleteCustom(q.id)}>✕</button>}
                  </div>
                  {q.kind === 'builtin' && q.needs && <small className="geoModelNote">Braucht im Modell: {q.needs}</small>}
                  {q.kind === 'custom' && q.rule && <small className="geoModelNote">{q.rule.source ? 'Quelle: ' + q.rule.source + ' · ' : ''}Art: {q.rule.kind}</small>}
                </div>
              ),
            )}
          </>
        )}

        {tab === 'check' && (
          <>
            <div className="offsetRow" style={{ marginBottom: '0.5rem' }}>
              <button type="button" className="uploadButton uploadButtonPrimary" disabled={props.running || props.models.length === 0 || selected === 0} onClick={props.onRun}>
                {props.running ? 'Prüfe…' : selected + ' gewählte Frage' + (selected === 1 ? '' : 'n') + ' prüfen'}
              </button>
              <button type="button" className="uploadButton" onClick={() => setTab('questions')}>Auswahl ändern</button>
              <button type="button" className="uploadButton" disabled={props.results.length + 0 === 0} onClick={props.onExport}>Export CSV</button>
            </div>
            {props.progress && <p className="chatHint">{props.progress}</p>}
            {props.models.length === 0 && <p className="chatEmpty">Zuerst IFC-Modelle laden.</p>}
            {props.results.length === 0 && props.models.length > 0 && !props.running && (
              <p className="chatEmpty">
                Noch keine Ergebnisse. Im Reiter «Modelle &amp; Parameter» jedem Modell die Rolle <em>Projekt</em> (geplanter Zustand) oder <em>Grundlage</em> (Bestand/Umgebung) geben, im Reiter «Fragen» die relevanten wählen, dann prüfen.
              </p>
            )}
            {props.classificationErrors.map((e, i) => <p key={i} className="chatError">{e}</p>)}
            {props.results.map((r) => <ResultRow key={r.id} r={r} onHighlight={props.onHighlight} />)}
            {props.counts.length > 0 && (
              <div className="inspectorSection" style={{ marginTop: '0.75rem' }}>
                <p className="inspectorSectionTitle">Erkannte Elemente je Kategorie</p>
                {props.counts.map((c) => (
                  <div className="inspectorRow" key={c.rule.id}>
                    <span className="inspectorKey">{c.rule.label}</span>
                    <span className="inspectorValue">{c.count}</span>
                  </div>
                ))}
              </div>
            )}
          </>
        )}

        {tab === 'setup' && (
          <>
            <p className="chatHint">
              <strong>Rolle der Modelle.</strong> «Projekt» = geplanter Zustand (neue Elemente, für die Berührungsprüfung Fragen 7–9). «Grundlage» = Bestand/Umgebung/Kataster (Werkleitungen daraus gelten als bestehend).
            </p>
            {props.models.map((m) => (
              <div className="offsetRow" key={m.modelId} style={{ marginBottom: '0.35rem' }}>
                <span className="clashMemberNames" title={m.fileName} style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis' }}>{m.fileName}</span>
                <select className="chatModelSelect" value={m.role} onChange={(e) => props.onRole(m.modelId, e.target.value as Role)}>
                  <option value="project">Projekt</option>
                  <option value="context">Grundlage</option>
                </select>
              </div>
            ))}
            <p className="label" style={{ marginTop: '0.75rem' }}>Parameter</p>
            {PARAM_FIELDS.map((f) => (
              <div className="offsetRow" key={f.key} style={{ marginBottom: '0.35rem' }}>
                <span style={{ flex: 1 }}>{f.label}</span>
                <input
                  className="chatInput"
                  style={{ width: '5rem' }}
                  type="number"
                  step="0.1"
                  min="0"
                  value={props.params[f.key]}
                  onChange={(e) => props.onParams({ ...props.params, [f.key]: Math.max(0, Number(e.target.value) || 0) })}
                />
                <span className="chatSubtitle">{f.unit}</span>
              </div>
            ))}
            <p className="chatHint">Voreinstellungen sind Annahmen (z. B. 12 m³ Substrat pro Baum, 2,5 m Nahbereich) – bitte mit den GSZ-Richtlinien abgleichen.</p>
          </>
        )}

        {tab === 'rules' && (
          <>
            <p className="chatHint">
              Wie Elemente erkannt werden (JSON). Stichwörter sind reguläre Ausdrücke ohne Gross-/Kleinschreibung und werden auf Name, Typ, Beschreibung, Tag und Eigenschaften angewendet.
              Kategorien dürfen frühere Kategorien per <code>{'{"cat":"…"}'}</code> verwenden.
            </p>
            <textarea
              className="chatInput"
              style={{ width: '100%', minHeight: '22rem', fontFamily: 'var(--mono, monospace)', fontSize: '0.72rem' }}
              spellCheck={false}
              value={props.rulesText}
              onChange={(e) => props.onRulesText(e.target.value)}
            />
            {props.rulesError && <p className="chatError">{props.rulesError}</p>}
            <button type="button" className="uploadButton" onClick={props.onResetRules}>Standardregeln wiederherstellen</button>
          </>
        )}

        {tab === 'inventory' && (
          <>
            <p className="chatHint">Was steckt in den Modellen? Hilft beim Anpassen der Regeln (IFC-Klassen, häufigste Namen).</p>
            <button type="button" className="uploadButton" onClick={props.onInventory} disabled={props.running}>Aktualisieren</button>
            {props.progress && <p className="chatHint">{props.progress}</p>}
            {props.inventory?.map((m) => (
              <div className="inspectorSection" key={m.modelName}>
                <p className="inspectorSectionTitle">{m.modelName}</p>
                {m.classes.slice(0, 40).map((c) => (
                  <div className="inspectorRow" key={c.ifcClass}>
                    <span className="inspectorKey">{c.ifcClass} ({c.count})</span>
                    <span className="inspectorValue">{c.names.join(', ')}</span>
                  </div>
                ))}
              </div>
            ))}
          </>
        )}
      </div>
    </aside>
  );
}
