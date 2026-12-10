// Minimal .xlsx reader: returns a getter for cell values on one named sheet.
// Only what the Bill Sheet needs (strings and numbers, merged cells), no formula evaluation.
import { unzipSync, strFromU8 } from 'fflate';

const decode = (s) => s
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
  .replace(/&apos;/g, "'").replace(/&amp;/g, '&');

function textOf(xml) {
  // Concatenate every <t>...</t> run (handles rich text)
  let out = '';
  for (const m of xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)) out += m[1];
  return decode(out);
}

function colNum(letters) {
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}

export function sheetNames(buf) {
  const files = unzipSync(new Uint8Array(buf), { filter: (f) => f.name === 'xl/workbook.xml' });
  const wb = files['xl/workbook.xml'] ? strFromU8(files['xl/workbook.xml']) : '';
  return [...wb.matchAll(/<sheet\b[^>]*name="([^"]*)"/g)].map((m) => decode(m[1]));
}

export function readSheet(buf, name) {
  const files = unzipSync(new Uint8Array(buf), {
    filter: (f) => /^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/sheet\d+\.xml)$/.test(f.name),
  });
  const get = (p) => (files[p] ? strFromU8(files[p]) : '');

  const wb = get('xl/workbook.xml');
  const sheet = [...wb.matchAll(/<sheet\b([^>]*)\/?>/g)]
    .map((m) => ({ name: decode((m[1].match(/name="([^"]*)"/) || [])[1] || ''), rid: (m[1].match(/r:id="([^"]*)"/) || [])[1] }))
    .find((s) => s.name === name);
  if (!sheet) return null;

  const rels = get('xl/_rels/workbook.xml.rels');
  const relTag = [...rels.matchAll(/<Relationship\b[^>]*>/g)].map((m) => m[0]).find((t) => t.includes(`Id="${sheet.rid}"`));
  const target = (relTag?.match(/Target="([^"]*)"/) || [])[1] || '';
  const path = 'xl/' + target.replace(/^\/?xl\//, '').replace(/^\//, '');
  const xml = get(path);
  if (!xml) return null;

  const shared = [...get('xl/sharedStrings.xml').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => textOf(m[1]));

  const cells = new Map();
  for (const m of xml.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const attrs = m[1];
    const body = m[2] || '';
    const ref = (attrs.match(/r="([A-Z]+)(\d+)"/) || []);
    if (!ref[1]) continue;
    const type = (attrs.match(/t="([^"]*)"/) || [])[1];
    let value = null;
    if (type === 'inlineStr') value = textOf(body);
    else {
      const v = (body.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
      if (v === undefined) continue;
      if (type === 's') value = shared[Number(v)] ?? '';
      else if (type === 'str' || type === 'e') value = decode(v);
      else if (type === 'b') value = v === '1';
      else value = Number(v);
    }
    cells.set(`${ref[2]}:${colNum(ref[1])}`, value);
  }

  const merges = [...xml.matchAll(/<mergeCell ref="([A-Z]+)(\d+):([A-Z]+)(\d+)"/g)].map((m) => ({
    c1: colNum(m[1]), r1: Number(m[2]), c2: colNum(m[3]), r2: Number(m[4]),
  }));

  return function cell(row, col) {
    for (const g of merges) {
      if (row >= g.r1 && row <= g.r2 && col >= g.c1 && col <= g.c2) { row = g.r1; col = g.c1; break; }
    }
    const v = cells.get(`${row}:${col}`);
    return typeof v === 'string' ? v.trim() : v ?? null;
  };
}
