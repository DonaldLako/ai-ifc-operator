import { useState } from 'react';
import type { Cond, CustomRule } from './rules/types.js';
import { validateCustomRules } from './rules/engine.js';

type Mode = 'cat' | 'text' | 'ifc';
type Pick = { mode: Mode; value: string };
type Kind = CustomRule['kind'];

const KIND_LABEL: Record<Kind, string> = {
  count: 'Anzahl – wie viele Objekte A gibt es?',
  distance: 'Abstand – A darf nicht näher als … an B liegen',
  overlap: 'Überlappung – A darf B nicht überlappen',
  attribute: 'Eigenschaft – A muss eine Eigenschaft haben',
};

function condToPick(c: Cond | undefined): Pick | null {
  if (!c) return { mode: 'text', value: '' };
  if ('cat' in c) return { mode: 'cat', value: c.cat };
  if ('ifc' in c) return { mode: 'ifc', value: c.ifc.join(', ') };
  if ('text' in c && !c.fields) return { mode: 'text', value: c.text.join(', ') };
  return null; // komplexe Bedingung: nur im JSON-Editor
}

function pickToCond(p: Pick): Cond {
  const parts = p.value.split(',').map((x) => x.trim()).filter(Boolean);
  if (p.mode === 'cat') return { cat: p.value };
  if (p.mode === 'ifc') return { ifc: parts };
  return { text: parts };
}

function PickEditor(props: {
  label: string;
  pick: Pick;
  categories: { id: string; label: string }[];
  onChange: (p: Pick) => void;
}) {
  const { pick } = props;
  return (
    <div className="geoForm" style={{ gridTemplateColumns: 'minmax(0,9rem) minmax(0,1fr)' }}>
      <label>
        {props.label}
        <select
          className="chatModelSelect"
          value={pick.mode}
          onChange={(e) => {
            const mode = e.target.value as Mode;
            props.onChange({ mode, value: mode === 'cat' ? props.categories[0]?.id ?? '' : '' });
          }}
        >
          <option value="cat">Kategorie</option>
          <option value="text">Stichwörter</option>
          <option value="ifc">IFC-Klasse</option>
        </select>
      </label>
      <label>
        {pick.mode === 'cat' ? 'Kategorie wählen' : pick.mode === 'text' ? 'Stichwörter, mit Komma getrennt' : 'z. B. IfcPipeSegment, IfcWall'}
        {pick.mode === 'cat' ? (
          <select className="chatModelSelect" value={pick.value} onChange={(e) => props.onChange({ ...pick, value: e.target.value })}>
            {props.categories.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
          </select>
        ) : (
          <input className="chatInput" value={pick.value} onChange={(e) => props.onChange({ ...pick, value: e.target.value })} />
        )}
      </label>
    </div>
  );
}

export default function GszQuestionEditor(props: {
  initial: CustomRule | null;
  categories: { id: string; label: string }[];
  onSave: (rule: CustomRule) => void;
  onCancel: () => void;
}) {
  const init = props.initial;
  const initA = init ? condToPick(init.a) : { mode: 'cat' as Mode, value: props.categories[0]?.id ?? '' };
  const initB = init && 'b' in init ? condToPick(init.b) : { mode: 'cat' as Mode, value: props.categories[0]?.id ?? '' };
  const simple = initA !== null && initB !== null;

  const [json, setJson] = useState(!simple);
  const [title, setTitle] = useState(init?.title ?? '');
  const [kind, setKind] = useState<Kind>(init?.kind ?? 'count');
  const [a, setA] = useState<Pick>(initA ?? { mode: 'text', value: '' });
  const [b, setB] = useState<Pick>(initB ?? { mode: 'text', value: '' });
  const [distance, setDistance] = useState(String(init && init.kind === 'distance' ? init.distance : 2.5));
  const [key, setKey] = useState(init && init.kind === 'attribute' ? init.key : '');
  const [value, setValue] = useState(init && init.kind === 'attribute' ? init.value ?? '' : '');
  const [source, setSource] = useState(init?.source ?? '');
  const [error, setError] = useState('');

  const build = (): CustomRule => {
    const id = init?.id ?? 'c_' + Date.now().toString(36);
    const base = { id, title: title.trim(), ...(source.trim() ? { source: source.trim() } : {}) };
    if (kind === 'count') return { ...base, kind, a: pickToCond(a) };
    if (kind === 'distance') return { ...base, kind, a: pickToCond(a), b: pickToCond(b), distance: Number(distance.replace(',', '.')) };
    if (kind === 'overlap') return { ...base, kind, a: pickToCond(a), b: pickToCond(b) };
    return { ...base, kind, a: pickToCond(a), key: key.trim(), ...(value.trim() ? { value: value.trim() } : {}) };
  };

  const [jsonText, setJsonText] = useState(() => JSON.stringify(init ?? { id: 'c_' + Date.now().toString(36), title: '', kind: 'count', a: { text: ['Baum'] } }, null, 2));

  const save = () => {
    let rule: unknown;
    try {
      rule = json ? JSON.parse(jsonText) : build();
    } catch (e) {
      setError('JSON-Fehler: ' + (e instanceof Error ? e.message : String(e)));
      return;
    }
    if (!json && !title.trim()) return setError('Bitte einen Titel (die Frage) eingeben.');
    if (!json && (kind === 'distance') && !(Number(distance.replace(',', '.')) >= 0)) return setError('Der Abstand muss eine Zahl ≥ 0 sein.');
    const { rules, errors } = validateCustomRules([rule]);
    if (!rules.length) return setError(errors.join(' ') || 'Ungültige Regel.');
    if (init) rules[0].id = init.id;
    props.onSave(rules[0]);
  };

  const needsB = kind === 'distance' || kind === 'overlap';

  return (
    <div className="geoModelRow" style={{ borderColor: 'var(--amber)' }}>
      <div className="geoModelHead">
        <strong>{init ? 'Frage bearbeiten' : 'Neue Frage'}</strong>
        <button type="button" className="uploadButton" onClick={() => { setJson(!json); setError(''); if (!json) setJsonText(JSON.stringify(build(), null, 2)); }}>
          {json ? 'Einfach' : 'JSON'}
        </button>
      </div>
      {json ? (
        <textarea
          className="chatInput"
          style={{ width: '100%', minHeight: '12rem', fontFamily: 'var(--mono, monospace)', fontSize: '0.72rem' }}
          spellCheck={false}
          value={jsonText}
          onChange={(e) => setJsonText(e.target.value)}
        />
      ) : (
        <>
          <label className="chatHint" style={{ display: 'flex', flexDirection: 'column', gap: '0.15rem' }}>
            Frage (Titel)
            <input className="chatInput" value={title} placeholder="z. B. Liegen neue Leitungen näher als 3 m an Bäumen?" onChange={(e) => setTitle(e.target.value)} />
          </label>
          <label className="chatHint" style={{ display: 'flex', flexDirection: 'column', gap: '0.15rem' }}>
            Art der Prüfung
            <select className="chatModelSelect" value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
              {(Object.keys(KIND_LABEL) as Kind[]).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
            </select>
          </label>
          <PickEditor label="Objekte A" pick={a} categories={props.categories} onChange={setA} />
          {needsB && <PickEditor label="Objekte B" pick={b} categories={props.categories} onChange={setB} />}
          {kind === 'distance' && (
            <label className="chatHint" style={{ display: 'flex', flexDirection: 'column', gap: '0.15rem' }}>
              Mindestabstand A–B in der Draufsicht (m)
              <input className="chatInput" style={{ width: '6rem' }} value={distance} onChange={(e) => setDistance(e.target.value)} />
            </label>
          )}
          {kind === 'attribute' && (
            <div className="geoForm">
              <label>Eigenschaft (Name)<input className="chatInput" value={key} onChange={(e) => setKey(e.target.value)} /></label>
              <label>Wert (optional)<input className="chatInput" value={value} onChange={(e) => setValue(e.target.value)} /></label>
            </div>
          )}
          <label className="chatHint" style={{ display: 'flex', flexDirection: 'column', gap: '0.15rem' }}>
            Quelle (optional, z. B. Richtlinie, Kapitel)
            <input className="chatInput" value={source} onChange={(e) => setSource(e.target.value)} />
          </label>
        </>
      )}
      {error && <p className="chatError">{error}</p>}
      <div className="offsetRow">
        <button type="button" className="uploadButton uploadButtonPrimary" onClick={save}>Speichern</button>
        <button type="button" className="uploadButton" onClick={props.onCancel}>Abbrechen</button>
      </div>
    </div>
  );
}
