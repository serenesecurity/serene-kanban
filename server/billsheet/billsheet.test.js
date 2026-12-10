import { test } from 'node:test';
import assert from 'node:assert/strict';
import { zipSync, strToU8 } from 'fflate';
import { readCanbraxOrder, priceCanbraxOrder, cleanRoom } from './orderform.js';
import { lookup, PRICE_BOOK } from './prices.js';
import { billSheetHtml } from './email.js';

// Build a tiny xlsx with an "Order Entry" sheet, cells given as { 'K20': 2075, ... }
function makeXlsx(cells) {
  const col = (ref) => ref.match(/[A-Z]+/)[0];
  const row = (ref) => Number(ref.match(/\d+/)[0]);
  const byRow = {};
  for (const [ref, v] of Object.entries(cells)) (byRow[row(ref)] ||= []).push([ref, v]);
  const rows = Object.keys(byRow).sort((a, b) => a - b).map((r) => `<row r="${r}">${byRow[r].map(([ref, v]) =>
    typeof v === 'number' ? `<c r="${ref}"><v>${v}</v></c>` : `<c r="${ref}" t="inlineStr"><is><t>${v}</t></is></c>`).join('')}</row>`).join('');
  return Buffer.from(zipSync({
    'xl/workbook.xml': strToU8('<workbook><sheets><sheet name="Order Entry" sheetId="1" r:id="rId1"/></sheets></workbook>'),
    'xl/_rels/workbook.xml.rels': strToU8('<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'),
    'xl/worksheets/sheet1.xml': strToU8(`<worksheet><sheetData>${rows}</sheetData></worksheet>`),
  }));
}

// Job 1690 as Measure Matrix wrote it (slots K and AA)
const job1690 = makeXlsx({
  K10: 'Front', K12: 'Secureview', K14: 'Hinged', K16: 'Black Satin', K20: 2075, K21: 1201, K22: 1201, K23: 1201,
  K24: 'Triple', K25: 'LHS', K26: 1030, K27: 'Lockwood 8654', K29: 'NO Cylinder',
  AA10: 'Laundry', AA12: 'Secureview', AA14: 'Hinged', AA16: 'Pearl White', AA20: 2049, AA21: 717, AA22: 717, AA23: 717,
  AA24: 'Triple', AA25: 'LHS', AA26: 1310, AA27: 'Lockwood 8654', AA29: 'NO Cylinder',
});

test('job 1690 matches Canbrax invoice INV 49814 exactly', () => {
  const sheet = priceCanbraxOrder(readCanbraxOrder(job1690), '1690');
  assert.equal(sheet.heading, 'Secureview Doors, Screens, Extrusions, Hardware as per purchase order 1690');
  assert.deepEqual(sheet.lines.map((l) => [l.desc, l.unit]), [
    ['Door 1 - Front Hinged Black Satin 2075x1201 Triple Lock LHS 1030 Lockwood 8654 No Cylinder', 766],
    ['Door 2 - Laundry Hinged Pearl White 2049x717 Triple Lock LHS 1310 Lockwood 8654 No Cylinder', 557],
  ]);
  assert.equal(sheet.subtotal, 1323);
  assert.equal(sheet.gst, 132.3);
  assert.equal(sheet.total, 1455.3);
  assert.equal(sheet.missing, 0);
});

test('screens, fire escapes and flyscreens price from the right grids', () => {
  const buf = makeXlsx({
    K162: 'Bed 1', K163: 2, K164: 'Secureview', K165: 'Pearl White', K168: '11 mm', K169: 900, K170: 1210,
    AA162: 'Bath', AA163: 1, AA164: 'Insect', AA165: 'Pearl White', AA168: '11 mm', AA169: 600, AA170: 600,
    K274: 'Bed 2', K275: 1, K276: 'Secureview', K277: 'Top Hinge', K278: 'Pearl White', K280: 1000, K281: 900,
  });
  const sheet = priceCanbraxOrder(readCanbraxOrder(buf), '1');
  assert.deepEqual(sheet.lines.map((l) => [l.qty, l.unit]), [[2, 294], [1, 43], [1, 676]]);
  assert.equal(sheet.subtotal, 2 * 294 + 43 + 676);
});

test('double stacking leaves are priced as one door with the 8653 lock', () => {
  const buf = makeXlsx({
    K10: 'Patio', K12: 'Secureview', K14: 'Sliding', K16: 'Pearl White', K20: 2087, K21: 1210, K24: 'Triple', K25: 'RHS', K26: 1050, K27: 'Lockwood 8653', K29: 'NO Cylinder',
    AA10: 'Patio', AA12: 'Secureview', AA14: 'Sliding', AA15: 'Centre Mount Frame', AA16: 'Pearl White', AA20: 2087, AA21: 1215, AA29: 'NO Cylinder',
  });
  const [line] = priceCanbraxOrder(readCanbraxOrder(buf), '1').lines;
  assert.equal(line.unit, 1474 + 59);
  assert.deepEqual(line.checks, []);
});

test('sizes outside the price book are flagged, never guessed', () => {
  assert.equal(lookup(PRICE_BOOK.Secureview.Hinged, 1500, 2100), null);
  const buf = makeXlsx({ K10: 'Big', K12: 'Secureview', K14: 'Hinged', K20: 2100, K21: 1500, K27: 'Lockwood 8654' });
  const sheet = priceCanbraxOrder(readCanbraxOrder(buf), '1');
  assert.equal(sheet.lines[0].unit, null);
  assert.equal(sheet.missing, 1);
  assert.match(billSheetHtml('1', sheet), /price needed/);
});

test('a workbook without an Order Entry sheet is not a Canbrax order', () => {
  const buf = Buffer.from(zipSync({ 'xl/workbook.xml': strToU8('<workbook><sheets><sheet name="BJS" r:id="rId1"/></sheets></workbook>') }));
  assert.equal(readCanbraxOrder(buf), null);
});

test('job 2257 sliding doors match the Canbrax order form', () => {
  const buf = makeXlsx({
    K10: 'Laundry', K12: 'Secureview', K14: 'Sliding', K16: 'Pearl White', K20: 2063, K21: 769, K24: 'Triple', K25: 'RHS', K26: 1322, K27: 'Lockwood 8653', K29: 'NO Cylinder',
    AA10: 'Master', AA12: 'Secureview', AA14: 'Sliding', AA16: 'Pearl White', AA20: 2063, AA21: 1221, AA24: 'Triple', AA25: 'RHS', AA26: 1322, AA27: 'Lockwood 8653', AA29: 'NO Cylinder',
  });
  assert.deepEqual(priceCanbraxOrder(readCanbraxOrder(buf), '2257').lines.map((l) => l.unit), [585, 789]);
});

test('job 2259 lockless sliding leaf is $110 under the standard price (matches INV total $1,262)', () => {
  const buf = makeXlsx({
    K10: 'Front - Le', K12: 'Secureview', K14: 'Sliding', K16: 'Pearl White', K20: 2053, K21: 910, K24: 'Triple', K25: 'RHS', K26: 1282, K27: 'Lockwood 8653', K29: 'NO Cylinder',
    AA10: 'Front - Le', AA12: 'Secureview', AA14: 'Sliding', AA16: 'Pearl White', AA20: 2053, AA21: 910, AA29: 'NO Cylinder',
    K162: 'Dining', K163: 1, K164: 'Secureview', K165: 'Pearl White', K168: '11 mm', K169: 1130, K170: 448,
  });
  const sheet = priceCanbraxOrder(readCanbraxOrder(buf), '2259');
  assert.deepEqual(sheet.lines.map((l) => l.unit), [634, 465, 163]);
  assert.equal(sheet.subtotal, 1262);
  assert.ok(sheet.lines.every((l) => l.checks.length === 0));
});

test('pivot doors are priced as hinged (job 1690 Front Entry)', () => {
  const buf = makeXlsx({
    K10: 'Front Entr', K12: 'Secureview', K14: 'Pivot', K16: 'Black Satin', K20: 2075, K21: 1201, K24: 'Triple', K25: 'LHS', K26: 1030, K27: 'Lockwood 8654', K29: 'NO Cylinder',
  });
  const [line] = priceCanbraxOrder(readCanbraxOrder(buf), '1690').lines;
  assert.equal(line.unit, 766);
  assert.equal(line.desc, 'Door 1 - Front Hinged Black Satin 2075x1201 Triple Lock LHS 1030 Lockwood 8654 No Cylinder');
});

test('room names cut off by the order form are tidied', () => {
  assert.equal(cleanRoom('Front - Le'), 'Front');
  assert.equal(cleanRoom('Front Entr'), 'Front');
  assert.equal(cleanRoom('Laundry'), 'Laundry');
  assert.equal(cleanRoom('Bed 1'), 'Bed 1');
  assert.equal(cleanRoom('Bedrooms'), 'Bedrooms');
});
