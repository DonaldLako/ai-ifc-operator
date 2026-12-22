import {
  type CategoryRule, type CheckElement, type CheckItem, type CheckParams, type CheckResult, type Classification,
  type Cond, type CustomRule, type GeometryProvider, type Status, type TextField, DEFAULT_PARAMS,
} from './types.js';
import { NON_PROJECT_CATEGORIES } from './defaultRules.js';
import { circleTris, concatTris, overlapArea, pointInTris, trisDistance } from './geometry2d.js';

const DEFAULT_FIELDS: TextField[] = ['name', 'objectType', 'description', 'tag', 'props'];

const regexCache = new Map<string, RegExp | null>();
function rx(src: string, errors: string[]): RegExp | null {
  if (regexCache.has(src)) return regexCache.get(src) ?? null;
  let r: RegExp | null = null;
  try {
    r = new RegExp(src, 'i');
  } catch {
    errors.push('Ungültiger regulärer Ausdruck: ' + src);
  }
  regexCache.set(src, r);
  return r;
}

function fieldText(el: CheckElement, f: TextField): string {
  switch (f) {
    case 'name': return el.name;
    case 'objectType': return el.objectType;
    case 'description': return el.description;
    case 'tag': return el.tag;
    case 'class': return el.ifcClass;
    case 'model': return el.modelName;
    case 'props': return Object.entries(el.props).map(([k, v]) => k + '=' + v).join('\n');
  }
}

function evalCond(c: Cond, el: CheckElement, member: Set<string>, errors: string[]): boolean {
  if ('ifc' in c) return c.ifc.some((t) => t.toLowerCase() === el.ifcClass.toLowerCase());
  if ('text' in c) {
    const hay = (c.fields ?? DEFAULT_FIELDS).map((f) => fieldText(el, f)).join('\n');
    return c.text.some((s) => rx(s, errors)?.test(hay) ?? false);
  }
  if ('prop' in c) {
    const kr = c.prop.key ? rx(c.prop.key, errors) : null;
    const vr = c.prop.value ? rx(c.prop.value, errors) : null;
    return Object.entries(el.props).some(([k, v]) => (!kr || kr.test(k)) && (!vr || vr.test(v)));
  }
  if ('model' in c) return rx(c.model, errors)?.test(el.modelName) ?? false;
  if ('role' in c) return el.role === c.role;
  if ('cat' in c) return member.has(c.cat);
  if ('not' in c) return !evalCond(c.not, el, member, errors);
  if ('any' in c) return c.any.some((x) => evalCond(x, el, member, errors));
  return c.all.every((x) => evalCond(x, el, member, errors));
}

export function validateRules(rules: CategoryRule[]): string[] {
  const errors: string[] = [];
  const seen = new Set<string>();
  const visit = (c: Cond) => {
    if ('text' in c) c.text.forEach((s) => rx(s, errors));
    else if ('prop' in c) {
      if (c.prop.key) rx(c.prop.key, errors);
      if (c.prop.value) rx(c.prop.value, errors);
    } else if ('model' in c) rx(c.model, errors);
    else if ('cat' in c) {
      if (!seen.has(c.cat)) errors.push('Kategorie "' + c.cat + '" wird verwendet, bevor sie definiert ist.');
    } else if ('not' in c) visit(c.not);
    else if ('any' in c) c.any.forEach(visit);
    else if ('all' in c) c.all.forEach(visit);
  };
  for (const r of rules) {
    visit(r.when);
    seen.add(r.id);
  }
  return Array.from(new Set(errors));
}

export function classify(elements: CheckElement[], rules: CategoryRule[]): Classification {
  const errors = validateRules(rules);
  const byCategory: Record<string, number[]> = {};
  for (const r of rules) byCategory[r.id] = [];
  for (const el of elements) {
    const member = new Set<string>();
    for (const r of rules) {
      if (evalCond(r.when, el, member, errors)) {
        member.add(r.id);
        byCategory[r.id].push(el.id);
      }
    }
  }
  return { byCategory, errors: Array.from(new Set(errors)) };
}

/* ---------------------------------------------------------------- checks */

type Ctx = {
  els: Map<number, CheckElement>;
  cat: Record<string, number[]>;
  geo: GeometryProvider;
  p: CheckParams;
};

const label = (e: CheckElement) => e.name || e.ifcClass + ' #' + e.id;
const cx = (e: CheckElement) => (e.bbox.min[0] + e.bbox.max[0]) / 2;
const cz = (e: CheckElement) => (e.bbox.min[2] + e.bbox.max[2]) / 2;
const get = (c: Ctx, ids: number[]) => ids.map((i) => c.els.get(i)).filter((e): e is CheckElement => !!e);
const bboxGap = (a: CheckElement, b: CheckElement) =>
  Math.hypot(
    Math.max(0, b.bbox.min[0] - a.bbox.max[0], a.bbox.min[0] - b.bbox.max[0]),
    Math.max(0, b.bbox.min[2] - a.bbox.max[2], a.bbox.min[2] - b.bbox.max[2]),
  );
const fmt = (n: number, d = 1) => n.toFixed(d).replace('.', ',');

function missing(question: string, id: string, what: string[]): CheckResult {
  return {
    id, question, status: 'unknown',
    headline: 'Nicht prüfbar – keine Elemente für: ' + what.join(', '),
    items: [],
    notes: ['Es wurden keine Elemente dieser Kategorie erkannt. Im Reiter «Regeln» die Stichwörter anpassen oder im «Inventar» nachsehen, wie die Elemente heissen.'],
  };
}

/** Trees (merged when treeMergeDistance > 0). */
function treeUnits(c: Ctx, ids: number[]): { rep: CheckElement; ids: number[] }[] {
  const els = get(c, ids);
  const d = c.p.treeMergeDistance;
  if (d <= 0) return els.map((e) => ({ rep: e, ids: [e.id] }));
  const units: { rep: CheckElement; ids: number[] }[] = [];
  for (const e of els) {
    const u = units.find((x) => Math.hypot(cx(x.rep) - cx(e), cz(x.rep) - cz(e)) <= d);
    if (u) u.ids.push(e.id);
    else units.push({ rep: e, ids: [e.id] });
  }
  return units;
}

/** Root-zone footprint of a tree: the pit(s) around it, else a circle. */
function treeZone(c: Ctx, tree: CheckElement, pits: CheckElement[]): { tris: Float32Array; pits: CheckElement[]; modelled: boolean } {
  const x = cx(tree), z = cz(tree);
  const own = pits.filter((p) => pointInTris(x, z, c.geo.tris(p.id)));
  if (own.length > 0) return { tris: concatTris(own.map((p) => c.geo.tris(p.id))), pits: own, modelled: true };
  return { tris: circleTris(x, z, c.p.treeRootRadius), pits: [], modelled: false };
}

function q1(c: Ctx): CheckResult {
  const q = 'Wie viele neue Bäume werden gepflanzt?';
  const units = treeUnits(c, c.cat.tree_new);
  const all = treeUnits(c, c.cat.tree_all).length;
  const unclassified = c.cat.tree_all.filter((i) => !c.cat.tree_new.includes(i) && !c.cat.tree_remove.includes(i) && !c.cat.tree_existing.includes(i));
  if (c.cat.tree_all.length === 0) return missing(q, 'q1', ['Bäume']);
  const notes = ['Gezählt werden Elemente (bzw. zusammengelegte Teile, falls «Baum-Zusammenlegung» > 0).'];
  const items: CheckItem[] = units.map((u) => ({ label: label(u.rep), ids: u.ids, status: 'info' }));
  if (unclassified.length > 0) {
    notes.push(unclassified.length + ' Baum-Element(e) ohne erkennbaren Status (neu/bestehend/fällen) – bitte Regeln prüfen.');
    items.push({ label: 'Bäume ohne Status (' + unclassified.length + ')', ids: unclassified, status: 'warn' });
  }
  return { id: 'q1', question: q, status: unclassified.length ? 'warn' : 'info', headline: units.length + ' neue Bäume (von ' + all + ' erkannten Bäumen)', items, notes };
}

function q2(c: Ctx): CheckResult {
  const q = 'Wie viele Bäume werden gefällt?';
  if (c.cat.tree_all.length === 0) return missing(q, 'q2', ['Bäume']);
  const units = treeUnits(c, c.cat.tree_remove);
  return {
    id: 'q2', question: q, status: 'info',
    headline: units.length + ' Bäume werden gefällt',
    items: units.map((u) => ({ label: label(u.rep), ids: u.ids, status: 'info' as Status })),
    notes: units.length === 0 ? ['Keine Bäume mit Fäll-Status erkannt (Stichwörter: fällen, entfernen, Rückbau, Abbruch …).'] : [],
  };
}

function q3(c: Ctx): CheckResult {
  const q = 'Gibt es bestehende Werkleitungen unterhalb/innerhalb von Baumgruben?';
  if (c.cat.tree_all.length === 0 || c.cat.utility_existing.length === 0) {
    return missing(q, 'q3', [c.cat.tree_all.length === 0 ? 'Bäume' : '', c.cat.utility_existing.length === 0 ? 'bestehende Werkleitungen' : ''].filter(Boolean));
  }
  const trees = get(c, c.cat.tree_all.filter((i) => !c.cat.tree_remove.includes(i)));
  const pits = get(c, c.cat.tree_pit);
  const utils = get(c, c.cat.utility_existing);
  c.geo.prefetch([...pits.map((p) => p.id), ...utils.map((u) => u.id)]);
  const items: CheckItem[] = [];
  let noPit = 0;
  for (const t of trees) {
    const zone = treeZone(c, t, pits);
    if (!zone.modelled) noPit++;
    for (const u of utils) {
      if (bboxGap(t, u) > c.p.treeRootRadius + 50) continue;
      if (trisDistance(zone.tris, c.geo.tris(u.id), 0) > 0) continue;
      let where = 'im Wurzelbereich (Radius ' + fmt(c.p.treeRootRadius) + ' m, keine Baumgrube modelliert)';
      if (zone.modelled) {
        const top = Math.max(...zone.pits.map((p) => p.bbox.max[1]));
        const bottom = Math.min(...zone.pits.map((p) => p.bbox.min[1]));
        where = u.bbox.max[1] < bottom ? 'unterhalb der Baumgrube' : u.bbox.min[1] > top ? 'oberhalb der Baumgrube' : 'innerhalb der Baumgrube';
      }
      items.push({ label: label(t) + ' ↔ ' + label(u) + ': ' + where, ids: [t.id, u.id, ...zone.pits.map((p) => p.id)], status: 'warn' });
    }
  }
  const notes = ['Lage in der Draufsicht; Höhenlage nur bei modellierter Baumgrube beurteilt.'];
  if (noPit > 0) notes.push(noPit + ' Bäume ohne modellierte Baumgrube – es wurde ein Kreis mit Radius ' + fmt(c.p.treeRootRadius) + ' m angenommen.');
  return {
    id: 'q3', question: q, status: items.length ? 'warn' : 'ok',
    headline: items.length ? items.length + ' Überschneidung(en) bestehender Werkleitungen mit Baumgruben/Wurzelbereich' : 'Keine bestehenden Werkleitungen in/unter Baumgruben gefunden',
    items, notes,
  };
}

function q4(c: Ctx): CheckResult {
  const q = 'Werden neue Werkleitungen unterhalb / im Nahbereich von bestehenden/neuen Bäumen projektiert?';
  if (c.cat.tree_all.length === 0 || c.cat.utility_new.length === 0) {
    return missing(q, 'q4', [c.cat.tree_all.length === 0 ? 'Bäume' : '', c.cat.utility_new.length === 0 ? 'neue Werkleitungen' : ''].filter(Boolean));
  }
  const trees = get(c, c.cat.tree_all.filter((i) => !c.cat.tree_remove.includes(i)));
  const pits = get(c, c.cat.tree_pit);
  const utils = get(c, c.cat.utility_new);
  c.geo.prefetch([...pits.map((p) => p.id), ...utils.map((u) => u.id)]);
  const items: (CheckItem & { d: number })[] = [];
  for (const t of trees) {
    const x = cx(t), z = cz(t);
    const dot = circleTris(x, z, 0.01, 6);
    const zone = concatTris([circleTris(x, z, c.p.utilityBuffer), ...pits.filter((p) => pointInTris(x, z, c.geo.tris(p.id))).map((p) => c.geo.tris(p.id))]);
    for (const u of utils) {
      if (bboxGap(t, u) > c.p.utilityBuffer + 50) continue;
      const ut = c.geo.tris(u.id);
      if (trisDistance(zone, ut, 0) > 0) continue;
      const d = trisDistance(dot, ut, 0);
      const status = c.cat.tree_new.includes(t.id) ? 'neuer' : c.cat.tree_existing.includes(t.id) ? 'bestehender' : '';
      items.push({ d, label: (status ? status + ' ' : '') + label(t) + ' ↔ ' + label(u) + ': ' + fmt(d) + ' m vom Stamm', ids: [t.id, u.id], status: 'warn' });
    }
  }
  items.sort((a, b) => a.d - b.d);
  return {
    id: 'q4', question: q, status: items.length ? 'warn' : 'ok',
    headline: items.length ? items.length + ' neue Leitung(en) im Nahbereich (≤ ' + fmt(c.p.utilityBuffer) + ' m) von Bäumen' : 'Keine neuen Werkleitungen im Nahbereich (≤ ' + fmt(c.p.utilityBuffer) + ' m) von Bäumen',
    items, notes: ['Abstand in der Draufsicht, gemessen vom Baumstamm (Mittelpunkt) bzw. innerhalb der Baumgrube.'],
  };
}

function q5(c: Ctx): CheckResult {
  const q = 'Ist ausreichend Substrat bzw. Erweiterungen projektiert worden?';
  if (c.cat.tree_new.length === 0) return missing(q, 'q5', ['neue Bäume']);
  const trees = treeUnits(c, c.cat.tree_new);
  const subs = get(c, c.cat.substrate);
  const pits = get(c, c.cat.tree_pit);
  if (subs.length === 0 && pits.length === 0) return missing(q, 'q5', ['Substrat / Baumgruben']);
  c.geo.prefetch([...subs, ...pits].map((s) => s.id));
  const vol = new Map<number, number>(); // tree rep id -> m³
  const src = new Map<number, number[]>();
  const viaPit = new Set<number>();
  const noVolume: number[] = [];
  const assign = (list: CheckElement[], pitFallback: boolean) => {
    for (const s of list) {
      const v = c.geo.volume(s.id);
      if (v === null) { if (!pitFallback) noVolume.push(s.id); continue; }
      const st = c.geo.tris(s.id);
      let owners = trees.filter((t) => pointInTris(cx(t.rep), cz(t.rep), st));
      if (owners.length === 0) {
        const near = trees.map((t) => ({ t, d: bboxGap(t.rep, s) })).filter((x) => x.d <= 1.5).sort((a, b) => a.d - b.d)[0];
        if (near) owners = [near.t];
      }
      if (pitFallback) owners = owners.filter((o) => !vol.has(o.rep.id));
      for (const o of owners) {
        vol.set(o.rep.id, (vol.get(o.rep.id) ?? 0) + v / owners.length);
        src.set(o.rep.id, [...(src.get(o.rep.id) ?? []), s.id]);
        if (pitFallback) viaPit.add(o.rep.id);
      }
    }
  };
  assign(subs, false);
  assign(pits, true); // trees without any substrate element: use their tree pit volume instead
  const items: CheckItem[] = [];
  let bad = 0;
  let unknown = 0;
  for (const t of trees) {
    const v = vol.get(t.rep.id);
    if (v === undefined) {
      unknown++;
      items.push({ label: label(t.rep) + ': kein Substrat/Baumgrube zugeordnet', ids: t.ids, status: 'warn' });
      bad++;
    } else if (v < c.p.substrateMinPerTree) {
      bad++;
      items.push({ label: label(t.rep) + ': ' + fmt(v) + ' m³ < ' + fmt(c.p.substrateMinPerTree) + ' m³ (Soll)', ids: [...t.ids, ...(src.get(t.rep.id) ?? [])], status: 'warn' });
    } else {
      items.push({ label: label(t.rep) + ': ' + fmt(v) + ' m³' + (viaPit.has(t.rep.id) ? ' (Baumgrube)' : '') + ' ✓', ids: [...t.ids, ...(src.get(t.rep.id) ?? [])], status: 'ok' });
    }
  }
  items.sort((a, b) => Number(b.status === 'warn') - Number(a.status === 'warn'));
  const notes = ['Soll-Volumen pro Baum: ' + fmt(c.p.substrateMinPerTree) + ' m³ (einstellbar). Volumen aus der 3D-Geometrie; geteilte Baumgräben werden auf die enthaltenen Bäume aufgeteilt.'];
  if (viaPit.size) notes.push(viaPit.size + ' Baum/Bäume ohne Substrat-Element: als Ersatz wurde das Volumen der Baumgrube verwendet.');
  if (noVolume.length) notes.push(noVolume.length + ' Substrat-Element(e) ohne berechenbares Volumen.');
  return {
    id: 'q5', question: q, status: bad ? 'warn' : 'ok',
    headline: bad ? bad + ' von ' + trees.length + ' neuen Bäumen mit zu wenig oder ohne Substrat' + (unknown ? ' (' + unknown + ' ohne Zuordnung)' : '') : 'Alle ' + trees.length + ' neuen Bäume haben ≥ ' + fmt(c.p.substrateMinPerTree) + ' m³',
    items, notes,
  };
}

function overlapPairs(c: Ctx, aIds: number[], bIds: number[], buffer = 0): { a: CheckElement; b: CheckElement; area: number; dist: number }[] {
  const A = get(c, aIds), B = get(c, bIds);
  const cand: [CheckElement, CheckElement][] = [];
  for (const a of A) for (const b of B) if (a.id !== b.id && bboxGap(a, b) <= buffer) cand.push([a, b]);
  c.geo.prefetch(Array.from(new Set(cand.flatMap(([a, b]) => [a.id, b.id]))));
  const out: { a: CheckElement; b: CheckElement; area: number; dist: number }[] = [];
  for (const [a, b] of cand) {
    const ta = c.geo.tris(a.id), tb = c.geo.tris(b.id);
    const dist = trisDistance(ta, tb, buffer);
    if (dist > buffer) continue;
    out.push({ a, b, area: dist === 0 ? overlapArea(ta, tb) : 0, dist });
  }
  return out;
}

function q6(c: Ctx): CheckResult {
  const q = 'Werden GSZ-Flächen als Bauinstallationsflächen verwendet?';
  if (c.cat.gsz_area.length === 0 || c.cat.bif.length === 0) {
    return missing(q, 'q6', [c.cat.gsz_area.length === 0 ? 'GSZ-Flächen' : '', c.cat.bif.length === 0 ? 'Bauinstallationsflächen' : ''].filter(Boolean));
  }
  const pairs = overlapPairs(c, c.cat.bif, c.cat.gsz_area, 0).filter((x) => x.area > 0.05);
  return {
    id: 'q6', question: q, status: pairs.length ? 'warn' : 'ok',
    headline: pairs.length ? pairs.length + ' Überlappung(en) von Bauinstallationsflächen mit GSZ-Flächen (' + fmt(pairs.reduce((s, p) => s + p.area, 0), 0) + ' m²)' : 'Keine Überlappung von Bauinstallationsflächen mit GSZ-Flächen',
    items: pairs.map((p) => ({ label: label(p.a) + ' ∩ ' + label(p.b) + ': ca. ' + fmt(p.area, 0) + ' m²', ids: [p.a.id, p.b.id], status: 'warn' as Status })),
    notes: ['Überlappung in der Draufsicht (Rasterschätzung der Fläche).'],
  };
}

function touch(c: Ctx, id: string, question: string, catId: string, what: string): CheckResult {
  const prot = c.cat[catId] ?? [];
  if (prot.length === 0) return missing(question, id, [what]);
  const excluded = new Set<number>();
  for (const k of NON_PROJECT_CATEGORIES) for (const i of c.cat[k] ?? []) excluded.add(i);
  const project = Array.from(c.els.values()).filter((e) => e.role === 'project' && !excluded.has(e.id)).map((e) => e.id);
  const pairs = overlapPairs(c, project, prot, c.p.protectBuffer);
  const byProt = new Map<number, { p: CheckElement; hits: CheckElement[] }>();
  for (const pr of pairs) {
    const g = byProt.get(pr.b.id) ?? { p: pr.b, hits: [] };
    g.hits.push(pr.a);
    byProt.set(pr.b.id, g);
  }
  const items: CheckItem[] = Array.from(byProt.values()).map((g) => ({
    label: label(g.p) + ': tangiert durch ' + g.hits.length + ' Projekt-Element(e), z. B. ' + g.hits.slice(0, 3).map(label).join(', '),
    ids: [g.p.id, ...g.hits.map((h) => h.id)], status: 'warn' as Status,
  }));
  return {
    id, question, status: items.length ? 'warn' : 'ok',
    headline: items.length ? items.length + ' von ' + prot.length + ' ' + what + ' tangiert' : 'Keines der ' + prot.length + ' ' + what + ' tangiert',
    items,
    notes: ['«Projekt-Elemente» = alle Elemente aus Modellen mit Rolle «Projekt» (ohne Schutz-/GSZ-/BIF-Flächen). Prüfung in der Draufsicht' + (c.p.protectBuffer > 0 ? ' mit Puffer ' + fmt(c.p.protectBuffer) + ' m.' : '.')],
  };
}

export const QUESTION_ORDER = ['q1', 'q2', 'q3', 'q4', 'q5', 'q6', 'q7', 'q8', 'q9'] as const;

export function runChecks(
  elements: CheckElement[],
  geo: GeometryProvider,
  rules: CategoryRule[],
  params: Partial<CheckParams> = {},
  only?: string[],
): { classification: Classification; results: CheckResult[] } {
  const classification = classify(elements, rules);
  const ctx: Ctx = { els: new Map(elements.map((e) => [e.id, e])), cat: classification.byCategory, geo, p: { ...DEFAULT_PARAMS, ...params } };
  for (const k of ['tree_pit', 'substrate', 'tree_all', 'tree_new', 'tree_remove', 'tree_existing', 'utility_existing', 'utility_new', 'gsz_area', 'bif', 'protect_nature', 'eco_valuable', 'gdp']) {
    ctx.cat[k] = ctx.cat[k] ?? [];
  }
  const all: Record<string, () => CheckResult> = {
    q1: () => q1(ctx), q2: () => q2(ctx), q3: () => q3(ctx), q4: () => q4(ctx), q5: () => q5(ctx), q6: () => q6(ctx),
    q7: () => touch(ctx, 'q7', 'Werden Naturschutz- bzw. Landschaftsschutzobjekte tangiert?', 'protect_nature', 'Natur-/Landschaftsschutzobjekte'),
    q8: () => touch(ctx, 'q8', 'Werden ökologisch wertvolle Flächen tangiert?', 'eco_valuable', 'ökologisch wertvollen Flächen'),
    q9: () => touch(ctx, 'q9', 'Werden GDP-Objekte tangiert?', 'gdp', 'GDP-Objekte'),
  };
  // `only` = explizite Auswahl (auch leer = keine Standardfrage); ohne Angabe laufen alle neun.
  const results = (only ?? [...QUESTION_ORDER]).filter((k) => all[k]).map((k) => all[k]());
  return { classification, results };
}

/** Inventory of what is in the models, to help writing rules. */
export function inventory(elements: CheckElement[]): { modelName: string; classes: { ifcClass: string; count: number; names: string[] }[] }[] {
  const byModel = new Map<string, Map<string, { count: number; names: Map<string, number> }>>();
  for (const e of elements) {
    const m = byModel.get(e.modelName) ?? new Map();
    const c = m.get(e.ifcClass) ?? { count: 0, names: new Map<string, number>() };
    c.count++;
    const n = e.name || '(ohne Name)';
    c.names.set(n, (c.names.get(n) ?? 0) + 1);
    m.set(e.ifcClass, c);
    byModel.set(e.modelName, m);
  }
  return Array.from(byModel.entries()).map(([modelName, classes]) => ({
    modelName,
    classes: Array.from(classes.entries())
      .map(([ifcClass, v]) => ({
        ifcClass, count: v.count,
        names: Array.from(v.names.entries()).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([n, k]) => n + (k > 1 ? ' ×' + k : '')),
      }))
      .sort((a, b) => b.count - a.count),
  }));
}


/* ---------------------------------------------------------- custom rules */

export function validateCustomRules(rules: unknown): { rules: CustomRule[]; errors: string[] } {
  const errors: string[] = [];
  const out: CustomRule[] = [];
  if (!Array.isArray(rules)) return { rules: [], errors: ['"rules" muss eine Liste sein.'] };
  const checkCond = (c: unknown, where: string): c is Cond => {
    const probe: string[] = [];
    try {
      evalCond(c as Cond, { id: 0, modelId: '', modelName: '', role: 'project', ifcClass: '', name: '', objectType: '', description: '', tag: '', props: {}, bbox: { min: [0, 0, 0], max: [0, 0, 0] } }, new Set(), probe);
    } catch {
      errors.push(where + ': ungültige Bedingung.');
      return false;
    }
    if (probe.length) {
      errors.push(where + ': ' + probe.join(' '));
      return false;
    }
    return !!c && typeof c === 'object';
  };
  rules.forEach((r, i) => {
    const x = r as Partial<CustomRule> & Record<string, unknown>;
    const where = 'Regel ' + (i + 1) + (x?.title ? ' («' + x.title + '»)' : '');
    if (!x || typeof x.title !== 'string' || !x.title.trim()) return void errors.push(where + ': "title" fehlt.');
    const id = typeof x.id === 'string' && x.id ? x.id : 'custom_' + (i + 1);
    if (!checkCond(x.a, where + ' (a)')) return;
    const base = { id, title: x.title.trim(), source: typeof x.source === 'string' ? x.source : undefined };
    if (x.kind === 'count') out.push({ ...base, kind: 'count', a: x.a as Cond });
    else if (x.kind === 'distance') {
      if (!checkCond(x.b, where + ' (b)')) return;
      const d = Number(x.distance);
      if (!Number.isFinite(d) || d < 0) return void errors.push(where + ': "distance" (Meter) fehlt.');
      out.push({ ...base, kind: 'distance', a: x.a as Cond, b: x.b as Cond, distance: d });
    } else if (x.kind === 'overlap') {
      if (!checkCond(x.b, where + ' (b)')) return;
      out.push({ ...base, kind: 'overlap', a: x.a as Cond, b: x.b as Cond });
    } else if (x.kind === 'attribute') {
      if (typeof x.key !== 'string' || !x.key) return void errors.push(where + ': "key" fehlt.');
      const probe: string[] = [];
      rx(x.key, probe);
      if (typeof x.value === 'string') rx(x.value, probe);
      if (probe.length) return void errors.push(where + ': ' + probe.join(' '));
      out.push({ ...base, kind: 'attribute', a: x.a as Cond, key: x.key, value: typeof x.value === 'string' ? x.value : undefined });
    } else errors.push(where + ': "kind" muss count, distance, overlap oder attribute sein.');
  });
  return { rules: out, errors };
}

export function runCustomRules(
  elements: CheckElement[],
  geo: GeometryProvider,
  baseRules: CategoryRule[],
  custom: CustomRule[],
  params: Partial<CheckParams> = {},
): CheckResult[] {
  const errors: string[] = [];
  const member = new Map<number, Set<string>>();
  for (const el of elements) {
    const m = new Set<string>();
    for (const r of baseRules) if (evalCond(r.when, el, m, errors)) m.add(r.id);
    member.set(el.id, m);
  }
  const ctx: Ctx = { els: new Map(elements.map((e) => [e.id, e])), cat: {}, geo, p: { ...DEFAULT_PARAMS, ...params } };
  const pick = (c: Cond) => elements.filter((e) => evalCond(c, e, member.get(e.id) as Set<string>, errors));
  return custom.map((r): CheckResult => {
    const A = pick(r.a);
    const note = r.source ? ['Quelle: ' + r.source] : [];
    if (A.length === 0) return { id: r.id, question: r.title, status: 'unknown', headline: 'Keine Elemente für Bedingung A gefunden', items: [], notes: [...note, 'Die Stichwörter der Regel passen auf kein Element – Regel oder Modellbenennung prüfen.'] };
    if (r.kind === 'count') {
      return { id: r.id, question: r.title, status: 'info', headline: A.length + ' Element(e)', items: A.slice(0, 200).map((e) => ({ label: label(e), ids: [e.id], status: 'info' as Status })), notes: note };
    }
    if (r.kind === 'attribute') {
      const kr = rx(r.key, errors), vr = r.value ? rx(r.value, errors) : null;
      const bad = A.filter((e) => !Object.entries(e.props).some(([k, v]) => (!kr || kr.test(k)) && (!vr || vr.test(v)) && v !== ''));
      return {
        id: r.id, question: r.title, status: bad.length ? 'warn' : 'ok',
        headline: bad.length ? bad.length + ' von ' + A.length + ' Element(en) ohne Eigenschaft «' + r.key + '»' + (r.value ? ' = «' + r.value + '»' : '') : 'Alle ' + A.length + ' Element(e) erfüllen die Anforderung',
        items: bad.slice(0, 200).map((e) => ({ label: label(e), ids: [e.id], status: 'warn' as Status })), notes: note,
      };
    }
    const B = pick(r.b);
    if (B.length === 0) return { id: r.id, question: r.title, status: 'unknown', headline: 'Keine Elemente für Bedingung B gefunden', items: [], notes: [...note, 'Die Stichwörter der Regel passen auf kein Element.'] };
    const buffer = r.kind === 'distance' ? r.distance : 0;
    const cand: [CheckElement, CheckElement][] = [];
    for (const a of A) for (const b of B) if (a.id !== b.id && bboxGap(a, b) <= buffer) cand.push([a, b]);
    geo.prefetch(Array.from(new Set(cand.flatMap(([a, b]) => [a.id, b.id]))));
    const items: (CheckItem & { d: number })[] = [];
    for (const [a, b] of cand) {
      const ta = geo.tris(a.id), tb = geo.tris(b.id);
      const d = trisDistance(ta, tb, buffer);
      if (d > buffer) continue;
      if (r.kind === 'overlap') {
        const area = overlapArea(ta, tb);
        if (area <= 0.05) continue;
        items.push({ d: 0, label: label(a) + ' ∩ ' + label(b) + ': ca. ' + fmt(area, 0) + ' m²', ids: [a.id, b.id], status: 'warn' });
      } else {
        items.push({ d, label: label(a) + ' ↔ ' + label(b) + ': ' + fmt(d) + ' m', ids: [a.id, b.id], status: 'warn' });
      }
    }
    items.sort((x, y) => x.d - y.d);
    void ctx;
    return {
      id: r.id, question: r.title, status: items.length ? 'warn' : 'ok',
      headline: items.length
        ? items.length + ' Verstoss/Verstösse (' + A.length + ' × ' + B.length + ' Elemente geprüft)'
        : 'Kein Verstoss (' + A.length + ' × ' + B.length + ' Elemente geprüft)',
      items, notes: [...note, 'Prüfung in der Draufsicht' + (r.kind === 'distance' ? ', Abstand ' + fmt(r.distance) + ' m.' : '.')],
    };
  });
}
