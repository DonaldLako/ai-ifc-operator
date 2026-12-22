/* Reads text out of an uploaded document (PDF, Word, plain text) in the browser. */

export const MAX_DOC_CHARS = 40_000;

export type DocText = { name: string; text: string; truncated: boolean; chars: number };

async function readPdf(buf: ArrayBuffer): Promise<string> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const worker = (await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')).default;
  pdfjs.GlobalWorkerOptions.workerSrc = worker;
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buf) }).promise;
  const pages: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const content = await page.getTextContent();
    let line = '';
    const lines: string[] = [];
    for (const item of content.items as Array<{ str?: string; hasEOL?: boolean }>) {
      line += item.str ?? '';
      if (item.hasEOL) {
        lines.push(line);
        line = '';
      }
    }
    if (line) lines.push(line);
    pages.push('--- Seite ' + i + ' ---\n' + lines.join('\n'));
  }
  return pages.join('\n\n');
}

async function readDocx(buf: ArrayBuffer): Promise<string> {
  type Api = { extractRawText: (o: { arrayBuffer: ArrayBuffer }) => Promise<{ value: string }> };
  const mod = (await import('mammoth/mammoth.browser.js')) as unknown as Api & { default?: Api };
  const api: Api = mod.default ?? mod;
  return (await api.extractRawText({ arrayBuffer: buf })).value;
}

export async function readDocument(file: File): Promise<DocText> {
  const lower = file.name.toLowerCase();
  let text: string;
  if (lower.endsWith('.pdf')) text = await readPdf(await file.arrayBuffer());
  else if (lower.endsWith('.docx')) text = await readDocx(await file.arrayBuffer());
  else if (/\.(txt|md|csv|json|xml|html?)$/.test(lower)) text = await file.text();
  else throw new Error('Dateityp nicht unterstützt (erlaubt: PDF, DOCX, TXT, MD, CSV, JSON).');
  text = text.replace(/\r\n/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!text) throw new Error('Kein Text im Dokument gefunden (gescanntes PDF ohne Textebene?).');
  const truncated = text.length > MAX_DOC_CHARS;
  return { name: file.name, text: truncated ? text.slice(0, MAX_DOC_CHARS) : text, truncated, chars: text.length };
}
