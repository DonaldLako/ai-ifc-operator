declare module 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url' {
  const url: string;
  export default url;
}
declare module 'mammoth/mammoth.browser.js';

declare module 'shpjs' {
  export function parseShp(shp: ArrayBuffer | DataView, prj?: string): import('geojson').Geometry[];
  export function parseDbf(dbf: ArrayBuffer | DataView, cpg?: string): Record<string, unknown>[];
  export function combine(parts: [import('geojson').Geometry[], Record<string, unknown>[]]): import('geojson').FeatureCollection;
}

declare module 'sql.js/dist/sql-wasm.wasm?url' {
  const url: string;
  export default url;
}
