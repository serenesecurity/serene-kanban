// Reads a Canbrax order form (OrderSS[job].xlsx, "Order Entry" sheet, as written by
// Measure Matrix) and prices every item from the Canbrax price book.
// Cell layout mirrors write_canbrax_order_xlsx() in measure-matrix-app generate.py.
import { readSheet } from './xlsx.js';
import { PRICE_BOOK, STANDARD_LOCK, LOCK_SET, PET_DOOR, lookup } from './prices.js';

const SLOT_COLS = [11, 27, 43, 59];
const DOOR_BLOCK_OFFSET = 76;
const SCREEN_BASE_ROWS = [162, 190, 218, 246];
const FE_BASE_ROW = 273;

const num = (v) => {
  const n = typeof v === 'number' ? v : parseFloat(String(v ?? '').replace(/[^\d.]/g, ''));
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
};
const str = (v) => (v === null || v === undefined ? '' : String(v).trim());
const style = (s) => {
  const t = str(s).toLowerCase();
  if (t.startsWith('secure')) return 'Secureview';
  if (t.startsWith('xceed')) return 'Xceed';
  if (t.startsWith('basix')) return 'BasiX';
  if (t.startsWith('insect') || t.startsWith('fly')) return 'Insect';
  return str(s);
};
const styleLabel = (s) => (s === 'Insect' ? 'Flyscreen' : s);
// Canbrax prices a pivot door as a hinged door and a French door as a double hinged door
const PRODUCT_ALIAS = { pivot: 'Hinged', french: 'Double Hinged' };
// Measure Matrix cuts room names to 10 characters for the Canbrax form ("Front - Left" -> "Front - Le").
// When a name hits that limit, drop the cut off last word, then any dangling dashes.
const ROOM_LIMIT = 10;
export function cleanRoom(r) {
  let room = str(r);
  if (room.length >= ROOM_LIMIT && /\s/.test(room)) room = room.replace(/\s+\S*$/, '');
  return room.replace(/(\s*[-–]\s*)+$/, '').replace(/\s*[-–]\s*/g, ' ').replace(/\s+/g, ' ').trim();
}
const product = (p) => PRODUCT_ALIAS[str(p).toLowerCase()] || str(p);

export function readCanbraxOrder(buf) {
  const cell = readSheet(buf, 'Order Entry');
  if (!cell) return null;

  const doors = [];
  for (let i = 0; i < SLOT_COLS.length * 2; i++) {
    const c = SLOT_COLS[i % SLOT_COLS.length];
    const r = DOOR_BLOCK_OFFSET * Math.floor(i / SLOT_COLS.length);
    const h = num(cell(20 + r, c));
    const widths = [21, 22, 23].map((o) => num(cell(o + r, c))).filter(Boolean);
    if (!h || !widths.length) continue;
    doors.push({
      room: cleanRoom(cell(10 + r, c)),
      style: style(cell(12 + r, c)),
      product: product(cell(14 + r, c)),
      centreMount: /centre mount/i.test(str(cell(15 + r, c))),
      colour: str(cell(16 + r, c)),
      h,
      w: Math.max(...widths),
      lockType: str(cell(24 + r, c)),
      lockSide: str(cell(25 + r, c)),
      lockHeight: num(cell(26 + r, c)),
      lockBrand: str(cell(27 + r, c)),
      noCylinder: /no cylinder/i.test(str(cell(29 + r, c))),
      petDoor: str(cell(42 + r, c)),
    });
  }

  const screens = [];
  for (let i = 0; i < SCREEN_BASE_ROWS.length * SLOT_COLS.length; i++) {
    const b = SCREEN_BASE_ROWS[Math.floor(i / SLOT_COLS.length)];
    const c = SLOT_COLS[i % SLOT_COLS.length];
    const h = num(cell(b + 7, c));
    const w = num(cell(b + 8, c));
    if (!h || !w) continue;
    screens.push({
      room: cleanRoom(cell(b, c)),
      qty: num(cell(b + 1, c)) || 1,
      style: style(cell(b + 2, c)),
      colour: str(cell(b + 3, c)),
      frame: str(cell(b + 6, c)).replace(/\s+/g, ''),
      h, w,
    });
  }

  const fireEscapes = [];
  for (const c of SLOT_COLS) {
    const b = FE_BASE_ROW;
    const h = num(cell(b + 7, c));
    const w = num(cell(b + 8, c));
    if (!h || !w) continue;
    fireEscapes.push({
      room: cleanRoom(cell(b + 1, c)),
      qty: num(cell(b + 2, c)) || 1,
      style: style(cell(b + 3, c)),
      hinge: str(cell(b + 4, c)),
      colour: str(cell(b + 5, c)),
      h, w,
    });
  }

  return { doors, screens, fireEscapes };
}

// Join the two leaves of a French door or a double stacking slider into one priced door.
function groupDoors(leaves) {
  const out = [];
  for (let i = 0; i < leaves.length; i++) {
    const a = leaves[i];
    const b = leaves[i + 1];
    const sameOpening = b && b.room === a.room && b.style === a.style && b.product === a.product;
    if (a.product === 'Double Hinged' && sameOpening) {
      out.push({ ...a, product: 'Double Hinged', w: a.w + b.w, h: Math.max(a.h, b.h), leaves: 2 });
      i++;
    } else if (a.product === 'Sliding' && sameOpening && (a.centreMount || b.centreMount)) {
      const lock = a.lockBrand ? a : b;
      out.push({ ...lock, product: 'Double Stacking', w: a.w + b.w, h: Math.max(a.h, b.h), leaves: 2 });
      i++;
    } else {
      out.push({ ...a, leaves: 1 });
    }
  }
  return out;
}

const money = (n) => Math.round(n * 100) / 100;

export function priceCanbraxOrder(order, jobNumber) {
  const lines = [];
  const notes = [];
  const styles = new Set();

  groupDoors(order.doors).forEach((d, i) => {
    styles.add(d.style);
    const book = PRICE_BOOK[d.style] || {};
    const hit = lookup(book[d.product], d.w, d.h);
    const checks = [];
    let unit = hit ? hit.price : null;

    const standard = STANDARD_LOCK[d.style] || 0;
    if (unit !== null && standard) {
      if (d.lockBrand) {
        if (LOCK_SET[d.lockBrand] !== undefined) unit += LOCK_SET[d.lockBrand] - standard;
        else checks.push(`no lock price for ${d.lockBrand}`);
      } else if (d.leaves === 1) {
        unit -= standard; // lockless leaf (e.g. fixed or non locking slider): standard lock not supplied
      }
      if (d.style !== 'Secureview') checks.push(`${styleLabel(d.style)} lock pricing not yet confirmed on a Canbrax invoice`);
    }
    if (!hit) checks.push(`no ${styleLabel(d.style)} ${d.product} price for ${d.h}x${d.w} (POA or missing from price book)`);

    const desc = [
      `Door ${i + 1} - ${d.room}`,
      d.style !== 'Secureview' ? styleLabel(d.style) : '',
      d.product, d.colour, `${d.h}x${d.w}`,
      d.lockType ? `${d.lockType} Lock` : '',
      d.lockSide, d.lockHeight || '', d.lockBrand,
      d.lockBrand && d.noCylinder ? 'No Cylinder' : '',
    ].filter(Boolean).join(' ');

    lines.push({ desc, qty: 1, unit: unit === null ? null : money(unit), checks });

    const pet = (d.petDoor.match(/^(Small|Medium|Large)/i) || [])[1];
    if (pet) {
      const size = pet[0].toUpperCase() + pet.slice(1).toLowerCase();
      lines.push({ desc: `Pet Door - ${size} (Door ${i + 1} ${d.room})`, qty: 1, unit: PET_DOOR[size], checks: [] });
    }
  });

  order.screens.forEach((s, i) => {
    styles.add(s.style);
    const hit = lookup((PRICE_BOOK[s.style] || {}).Screen, s.w, s.h);
    lines.push({
      desc: [`Window ${i + 1} - ${s.room}`, styleLabel(s.style), s.frame, s.colour, `${s.h}x${s.w}`].filter(Boolean).join(' '),
      qty: s.qty,
      unit: hit ? hit.price : null,
      checks: hit ? [] : [`no ${styleLabel(s.style)} screen price for ${s.h}x${s.w}`],
    });
  });

  order.fireEscapes.forEach((f, i) => {
    styles.add(f.style);
    const hit = lookup((PRICE_BOOK[f.style] || {})['Fire Escape'], f.w, f.h);
    lines.push({
      desc: [`Fire Escape ${i + 1} - ${f.room}`, styleLabel(f.style), f.hinge, f.colour, `${f.h}x${f.w}`].filter(Boolean).join(' '),
      qty: f.qty,
      unit: hit ? hit.price : null,
      checks: hit ? [] : [`no ${styleLabel(f.style)} fire escape price for ${f.h}x${f.w} (POA)`],
    });
  });

  const brand = [...styles].filter((s) => s !== 'Insect')[0] || 'Secureview';
  const heading = `${brand} Doors, Screens, Extrusions, Hardware as per purchase order ${jobNumber}`;

  const subtotal = money(lines.reduce((t, l) => t + (l.unit === null ? 0 : l.unit * l.qty), 0));
  const gst = money(subtotal * 0.1);
  const missing = lines.filter((l) => l.unit === null).length;
  if (!lines.length) notes.push('No Canbrax items found on the order form.');

  return { heading, lines, subtotal, gst, total: money(subtotal + gst), missing };
}
