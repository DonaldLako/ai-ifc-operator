import type { CategoryRule } from './types.js';

/** Default classification for the GSZ tree/green review. Everything is plain
 *  keyword/regex matching on IFC class, name, type, description, tag and
 *  property values — adjust the words to the naming used in your projects. */

const STATUS_NEW = ['neupflanz', 'pflanzung', 'zu pflanzen', 'neu', 'projektiert', 'geplant', 'new', 'planned'];
const STATUS_REMOVE = ['fäll', 'faell', 'zu entfernen', 'entfernen', 'rückbau', 'rueckbau', 'abbruch', 'abbrechen', 'demontage', 'remove', 'demolish'];
const STATUS_EXISTING = ['bestehend', 'bestand', 'existing', 'erhalten', 'erhalt', 'bleibt'];

export const DEFAULT_RULES: CategoryRule[] = [
  {
    id: 'tree_pit',
    label: 'Baumgruben',
    when: { text: ['baumgrube', 'baumscheibe', 'pflanzgrube', 'wurzelraum', 'baumgraben', 'tree.?pit'] },
  },
  {
    id: 'substrate',
    label: 'Substrat / Erweiterungen',
    when: { text: ['substrat', 'baumsubstrat', 'wurzelraumerweiterung', 'wurzelraum.?erweiterung', 'pflanzsubstrat', 'strukturboden'] },
  },
  {
    id: 'tree_all',
    label: 'Bäume (alle)',
    when: {
      all: [
        {
          any: [
            { text: ['(baum|bäume|baeume|\\btree)(?!grube|scheibe|substrat|schutz|streifen|pfahl|graben)'] },
            { prop: { key: 'baumart|botan|gattung|stammumfang|kronendurchmesser|species|stammdurchmesser' } },
          ],
        },
        { not: { cat: 'tree_pit' } },
        { not: { cat: 'substrate' } },
      ],
    },
  },
  {
    id: 'tree_remove',
    label: 'Bäume – zu fällen',
    when: { all: [{ cat: 'tree_all' }, { text: STATUS_REMOVE }] },
  },
  {
    id: 'tree_new',
    label: 'Bäume – neu',
    when: { all: [{ cat: 'tree_all' }, { text: STATUS_NEW }, { not: { cat: 'tree_remove' } }, { not: { text: STATUS_EXISTING } }] },
  },
  {
    id: 'tree_existing',
    label: 'Bäume – bestehend',
    when: { all: [{ cat: 'tree_all' }, { not: { cat: 'tree_remove' } }, { not: { cat: 'tree_new' } }, { text: STATUS_EXISTING }] },
  },
  {
    id: 'utility_all',
    label: 'Werkleitungen (alle)',
    when: {
      any: [
        {
          ifc: [
            'IfcPipeSegment', 'IfcPipeFitting', 'IfcCableSegment', 'IfcCableFitting', 'IfcCableCarrierSegment',
            'IfcCableCarrierFitting', 'IfcDuctSegment', 'IfcDuctFitting', 'IfcFlowSegment', 'IfcFlowFitting',
            'IfcDistributionChamberElement',
          ],
        },
        { text: ['leitung', 'kabel', 'rohr', 'kanal', 'schacht', 'haltung', 'hydrant', 'fernwärme', 'fernwaerme', 'trinkwasser', 'abwasser', 'glasfaser', '\\bpipe', '\\bcable'] },
      ],
    },
  },
  {
    id: 'utility_existing',
    label: 'Werkleitungen – bestehend',
    when: {
      all: [
        { cat: 'utility_all' },
        { any: [{ text: STATUS_EXISTING }, { role: 'context' }] },
        { not: { text: STATUS_NEW } },
      ],
    },
  },
  {
    id: 'utility_new',
    label: 'Werkleitungen – neu / projektiert',
    when: { all: [{ cat: 'utility_all' }, { not: { cat: 'utility_existing' } }] },
  },
  {
    id: 'gsz_area',
    label: 'GSZ-Flächen',
    when: { text: ['\\bgsz\\b', 'grün stadt zürich', 'gruen stadt zuerich', 'grünflächen? der stadt'] },
  },
  {
    id: 'bif',
    label: 'Bauinstallationsflächen',
    when: { text: ['bauinstallation', 'installationsplatz', 'installationsfläche', 'installationsflaeche', '\\bbif\\b', 'baustelleneinrichtung', 'lagerplatz', 'installationsareal'] },
  },
  {
    id: 'protect_nature',
    label: 'Natur-/Landschaftsschutzobjekte',
    when: { text: ['naturschutz', 'landschaftsschutz', 'schutzobjekt', 'schutzgebiet', '\\bnsg\\b', '\\blsg\\b', 'biotop', 'inventar.{0,20}natur'] },
  },
  {
    id: 'eco_valuable',
    label: 'Ökologisch wertvolle Flächen',
    when: { text: ['ökologisch', 'oekologisch', 'ausgleichsfläche', 'ausgleichsflaeche', 'magerwiese', 'extensivwiese', 'biodivers', 'trockenwiese', 'feuchtgebiet', 'ruderal', 'lebensraum', 'vernetzung'] },
  },
  {
    id: 'gdp',
    label: 'GDP-Objekte (Gartendenkmalpflege)',
    when: { text: ['gartendenkmal', '\\bgdp\\b', 'denkmal', 'schutzwürdig', 'schutzwuerdig'] },
  },
];

/** Categories that are never counted as "project objects" in the Q7–Q9 touch tests. */
export const NON_PROJECT_CATEGORIES = ['protect_nature', 'eco_valuable', 'gdp', 'gsz_area', 'bif'];
