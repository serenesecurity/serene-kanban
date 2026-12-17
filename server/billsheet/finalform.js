// Reads a FINAL Canbrax order form (the copy saved in OneDrive and emailed to Canbrax).
// Everything comes straight off its "Order Form" sheet: rooms, sizes, locks and
// Canbrax's own price for each item (the values Excel saved with the file).
// Powdercoat columns are ignored on purpose.
import { readSheet } from './xlsx.js';
import { cleanRoom } from './orderform.js';

const DOOR_COLS = [1, 17, 33, 49]; // A, Q, AG, AW
const COL = { A: 1, C: 3, E: 5, J: 10, L: 12, N: 14, O: 15, R: 18, S: 19, U: 21, V: 22, AG: 33, AT: 46, BB: 54 };
const MAX_ROW = 600;

const str = (v) => (v === null || v === undefined ? '' : String(v).trim());
const num = (v) => {
  const n = typeof v === 'number' ? v : parseFloat(String(v ?? '').replace(/[^\d.-]/g, ''));
  return Number.isFinite(n) ? n : 0;
};
const mm = (v) => Math.round(num(v)) || null;
const money = (n) => Math.round(n * 100) / 100;
const PRODUCT_ALIAS = { pivot: 'Hinged', french: 'Double Hinged' };
const product = (p) => PRODUCT_ALIAS[str(p).toLowerCase()] || str(p);
const label = (s) => (/^(insect|fly)/i.test(s) ? 'Flyscreen' : s);

export function readFinalOrderForm(buf, jobNumber) {
  const cell = readSheet(buf, 'Order Form');
  if (!cell) return null;

  const lines = [];
  const pageTotals = [];
  let doorNo = 0;
  let winNo = 0;
  let feNo = 0;

  for (let r = 1; r <= MAX_ROW; r++) {
    const a = str(cell(r, COL.A));

    // Page header: "Total (ex-GST):" with the page total in U
    if (str(cell(r, 14)).startsWith('Total (ex-GST)')) pageTotals.push(num(cell(r, COL.U)));

    // Door price row = the row above the "G" (glass/make size) row
    if (a === 'G' && r > 40) {
      const p = r - 1;
      for (const c of DOOR_COLS) {
        const price = num(cell(p, c));
        const room = cleanRoom(cell(p - 40, c));
        const h = mm(cell(p - 30, c + 1));
        if (!price && !h) continue;
        const widths = [cell(p - 33, c + 6), cell(p - 30, c + 6), cell(p - 28, c + 6)].map(mm).filter(Boolean);
        const w = widths.length ? Math.max(...widths) : null;
        const style = str(cell(p - 40, c + 9));
        const lockType = str(cell(p - 37, c));
        const brand = str(cell(p - 37, c + 8));
        doorNo++;
        const desc = [
          `Door ${doorNo} - ${room}`,
          style && !/^secure/i.test(style) ? label(style) : '',
          product(cell(p - 39, c)), str(cell(p - 38, c)),
          h && w ? `${h}x${w}` : '',
          lockType ? `${lockType} Lock` : '',
          str(cell(p - 37, c + 3)), mm(cell(p - 37, c + 5)) || '', brand,
          brand && /no cylinder/i.test(str(cell(p - 36, c))) ? 'No Cylinder' : '',
        ].filter(Boolean).join(' ');
        const qty = num(cell(p - 40, c + 7)) || 1;
        lines.push({ kind: 'door', desc, qty, unit: price ? money(price / qty) : null, checks: price ? [] : ['no Canbrax price on the order form'] });
      }
    }

    // Window screens table: header row "Room ... Price" (price in AT), items every 2 rows
    if (a === 'Room' && str(cell(r, COL.AT)) === 'Price') {
      for (let i = r + 1; i <= r + 32; i += 2) {
        const room = str(cell(i, COL.A));
        const price = num(cell(i, COL.AT));
        const drop = mm(cell(i, COL.S));
        if (!room && !price && !drop) continue;
        if (/^(qty|m:|room)$/i.test(room)) break;
        const qty = num(cell(i + 1, COL.C)) || 1;
        winNo++;
        lines.push({
          kind: 'window',
          desc: [`Window ${winNo} - ${cleanRoom(room)}`, label(str(cell(i, COL.E))), str(cell(i, COL.L)).replace(/\s+/g, ''), str(cell(i, COL.N)), drop ? `${drop}x${mm(cell(i, COL.V))}` : ''].filter(Boolean).join(' '),
          qty,
          unit: price ? money(price / qty) : null,
          checks: price ? [] : ['no Canbrax price on the order form'],
        });
      }
    }

    // Fire escapes: header row "Room ... Price" with price in AG
    if (a === 'Room' && str(cell(r, COL.AG)) === 'Price') {
      for (let i = r + 1; i <= r + 8; i += 2) {
        const room = str(cell(i, COL.A));
        const price = num(cell(i, COL.AG));
        if (!room && !price) continue;
        const qty = num(cell(i + 1, COL.C)) || 1;
        feNo++;
        lines.push({
          kind: 'fire escape',
          desc: [`Fire Escape ${feNo} - ${cleanRoom(room)}`, label(str(cell(i, COL.E))), str(cell(i, COL.J)), `${mm(cell(i, COL.O))}x${mm(cell(i, COL.R))}`].filter(Boolean).join(' '),
          qty,
          unit: price ? money(price / qty) : null,
          checks: price ? [] : ['no Canbrax price on the order form'],
        });
      }
    }

    // Extrusions and hardware ordered separately (price in BB, powdercoat column ignored)
    if (a === 'Item' && str(cell(r, COL.BB)) === 'Price') {
      for (let i = r + 1; i <= r + 10; i++) {
        const item = str(cell(i, COL.A));
        const price = num(cell(i, COL.BB));
        if (!item || !price) continue;
        lines.push({ kind: 'extra', desc: item, qty: 1, unit: money(price), checks: [] });
      }
    }
  }

  if (!lines.length) return null;
  const subtotal = money(lines.reduce((t, l) => t + (l.unit ?? 0) * l.qty, 0));
  // Every page header repeats the order's total ex GST, so take the largest
  const formTotal = money(pageTotals.length ? Math.max(...pageTotals) : 0);
  const gst = money(subtotal * 0.1);
  const style = (lines.find((l) => l.kind !== 'extra')?.desc.match(/Xceed|BasiX/) || ['Secureview'])[0];
  return {
    heading: `${style} Doors, Screens, Extrusions, Hardware as per purchase order ${jobNumber}`,
    lines,
    subtotal,
    gst,
    total: money(subtotal + gst),
    missing: lines.filter((l) => l.unit === null).length,
    formTotal,
    source: 'final',
  };
}
