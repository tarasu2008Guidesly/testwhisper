import fs from 'node:fs';
import zlib from 'node:zlib';

/**
 * Reads the first sheet of an .xlsx file as rows of text, without extra packages.
 * An .xlsx file is a zip of XML files.
 */
export function readXlsx(file: string): string[][] {
  const zip = unzip(fs.readFileSync(file));
  const text = (name: string) => zip.get(name)?.toString('utf8') ?? '';

  const shared = [...text('xl/sharedStrings.xml').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => joinRuns(m[1]));
  // The first sheet in the workbook's order
  const firstId = text('xl/workbook.xml').match(/<sheet\b[^>]*\br:id="([^"]+)"/)?.[1];
  const target = [...text('xl/_rels/workbook.xml.rels').matchAll(/<Relationship\b[^>]*>/g)]
    .map((m) => m[0])
    .find((rel) => rel.includes(`Id="${firstId}"`))
    ?.match(/Target="([^"]+)"/)?.[1];
  const sheetName = target ? `xl/${target.replace(/^\/?xl\//, '')}` : 'xl/worksheets/sheet1.xml';
  const sheet = text(sheetName);
  if (!sheet) throw new Error(`${file}: no sheet found`);

  const rows: string[][] = [];
  for (const row of sheet.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const cells: string[] = [];
    for (const cell of row[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attributes = cell[1];
      const body = cell[2] ?? '';
      const column = columnIndex(attributes.match(/\br="([A-Z]+)\d+"/)?.[1] ?? '');
      const type = attributes.match(/\bt="(\w+)"/)?.[1];
      const value = body.match(/<v>([\s\S]*?)<\/v>/)?.[1] ?? '';
      const content = type === 's' ? (shared[Number(value)] ?? '') : type === 'inlineStr' ? joinRuns(body) : decode(value);
      cells[column >= 0 ? column : cells.length] = content;
    }
    rows.push(Array.from(cells, (cell) => cell ?? ''));
  }
  return rows;
}

const columnIndex = (letters: string) => [...letters].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0) - 1;
const joinRuns = (xml: string) => [...xml.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((m) => decode(m[1])).join('');
const decode = (xml: string) =>
  xml
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&amp;/g, '&');

/** The files of a zip archive, read from its central directory. */
function unzip(data: Buffer): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  let end = data.length - 22;
  while (end >= 0 && data.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) throw new Error('This is not an .xlsx file');
  let entry = data.readUInt32LE(end + 16);
  const count = data.readUInt16LE(end + 10);
  for (let i = 0; i < count; i++) {
    const method = data.readUInt16LE(entry + 10);
    const size = data.readUInt32LE(entry + 20);
    const nameLength = data.readUInt16LE(entry + 28);
    const extraLength = data.readUInt16LE(entry + 30);
    const commentLength = data.readUInt16LE(entry + 32);
    const local = data.readUInt32LE(entry + 42);
    const name = data.toString('utf8', entry + 46, entry + 46 + nameLength);
    const start = local + 30 + data.readUInt16LE(local + 26) + data.readUInt16LE(local + 28);
    const raw = data.subarray(start, start + size);
    if (method === 0) files.set(name, raw);
    else if (method === 8) files.set(name, zlib.inflateRawSync(raw));
    entry += 46 + nameLength + extraLength + commentLength;
  }
  return files;
}
