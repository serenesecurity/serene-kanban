// Performance report.
// Live from ServiceM8 (every board sync): revenue invoiced by day, units sold by day.
// Weekly from the Monday refresh (Claude, via Make.com): product orders, Kanban parts costs.
// David's own prices for estimated or unpriced items are saved separately and applied on the page.
import { readFileSync, writeFileSync } from 'fs';
import { join } from 'path';

export const UNIT_TYPES = ['Security & barrier doors', 'Insect doors', 'Security & barrier windows', 'Insect windows', 'Internal blinds', 'External blinds', 'Plantation shutters'];

const SKIP = /closer|build.?out|pet door|lock ?guard|stop bead|powdercoat|surcharge|colour|deposit|partial invoice|discount|saving|pelmet|cassette|\bhandle\b(?! side)|accessor|install(ation)? only|removal|travel|\bmotor\b|\bremote\b|charger|hub|door lock\b|smart lock/i;

// Doors count per panel: centre closing or a pair = 2, double stacking = 2, double stacking centre closing = 4.
export function doorPanels(name = '') {
  const n = name.toLowerCase();
  const centre = /cent(re|er) ?clos|\(pair\)|\bpair\b|french|double door/.test(n);
  const stack = /double ?stack/.test(n);
  return (centre ? 2 : 1) * (stack ? 2 : 1);
}

// Same rules as the Monday refresh's units.py. Name based, as ServiceM8 line items carry the product name.
export function classifyUnit(name = '') {
  const n = name.toLowerCase();
  if (SKIP.test(name)) return null;
  if (n.includes('shutter')) return 'Plantation shutters';
  if (/zip ?screen|zip blind|external|outdoor|awning|straight drop/.test(n)) return 'External blinds';
  if (/blind/.test(n)) return 'Internal blinds';
  const insect = /insect|fly ?screen|flyscreen/.test(n);
  if (/\bdoor\b/.test(n)) return insect ? 'Insect doors' : 'Security & barrier doors';
  if (/window/.test(n)) return insect ? 'Insect windows' : 'Security & barrier windows';
  return null;
}

const day = (s) => (s && !String(s).startsWith('0000') ? String(s).slice(0, 10) : null);
const truthy = (v) => v === true || v === 1 || v === '1' || v === 'true';
const isActive = (x) => String(x.active ?? '1') !== '0';

// Product looking lines from the last 12 months that no rule counted, so gaps can be spotted.
function topUnclassified(allMaterials, jobsById) {
  const since = new Date(Date.now() - 365 * 864e5).toISOString().slice(0, 10);
  const counts = {};
  for (const m of allMaterials) {
    const j = jobsById.get(m.job_uuid);
    if (!j || !isActive(m) || !['Work Order', 'Completed'].includes(j.status) || (day(j.work_order_date) || '') < since) continue;
    const name = String(m.name || '').split(' -- ')[0].trim();
    if (!/door|window|screen|blind|shutter|awning/i.test(name) || classifyUnit(m.name || '')) continue;
    counts[name] = (counts[name] || 0) + (parseFloat(m.quantity) || 0);
  }
  return Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 40);
}

export function buildLive(allJobs = [], allMaterials = []) {
  const revenueByDay = {};
  const invoicesByDay = {};
  const unitsByDay = {};
  const jobsById = new Map();

  for (const j of allJobs) {
    if (!isActive(j)) continue;
    jobsById.set(j.uuid, j);
    const invDay = day(j.invoice_date);
    // Revenue = every invoice on ServiceM8's Invoices screen (completed jobs, sent or not),
    // plus invoices sent on jobs not yet completed (deposits and prepaid jobs).
    const sent = truthy(j.invoice_sent) || Boolean(day(j.invoice_sent_stamp));
    if (invDay && (j.status === 'Completed' || sent)) {
      const amt = parseFloat(j.total_invoice_amount || 0) / 1.1;
      revenueByDay[invDay] = Math.round(((revenueByDay[invDay] || 0) + amt) * 100) / 100;
      invoicesByDay[invDay] = (invoicesByDay[invDay] || 0) + 1;
    }
  }

  for (const m of allMaterials) {
    if (!isActive(m) || !m.job_uuid) continue;
    const j = jobsById.get(m.job_uuid);
    if (!j) continue;
    const id = String(j.generated_job_id || '');
    if (/[A-Za-z]$/.test(id) || id === '64' || id === '399') continue; // deposit jobs and reminder lists
    if (!['Work Order', 'Completed'].includes(j.status)) continue;
    const accepted = day(j.work_order_date);
    if (!accepted) continue;
    const type = classifyUnit(m.name || '');
    let qty = parseFloat(m.quantity) || 0;
    if (!type || qty <= 0) continue;
    if (type.endsWith('doors')) qty *= doorPanels(m.name || '');
    unitsByDay[accepted] = unitsByDay[accepted] || {};
    unitsByDay[accepted][type] = (unitsByDay[accepted][type] || 0) + qty;
  }

  return { revenueByDay, invoicesByDay, unitsByDay, jobs: buildJobs(allJobs, allMaterials), unclassified: topUnclassified(allMaterials, jobsById), syncedAt: new Date().toISOString() };
}

// Per job value for the job margin table. A job and its deposit jobs (2239A, 2222B) are one job.
// invoiced: every invoice counted as revenue (same rule as above). toInvoice: what is left on an open job.
const JOBS_SINCE = '2026-09-01';
export function buildJobs(allJobs = [], allMaterials = []) {
  const out = {};
  const baseOf = (j) => String(j.generated_job_id || '').replace(/[A-Za-z]+$/, '');
  const recentBases = new Set(allJobs.filter((j) => isActive(j) && [j.work_order_date, j.invoice_date, j.completion_date].some((d) => (day(d) || '') >= JOBS_SINCE)).map(baseOf));
  for (const j of allJobs) {
    if (!isActive(j)) continue;
    const id = String(j.generated_job_id || '');
    const base = baseOf(j);
    if (!base || base === '64' || base === '399' || !recentBases.has(base)) continue;
    const isBase = base === id;
    const rec = out[base] || (out[base] = { job: base, suburb: '', status: '', completed: null, invoiced: 0, toInvoice: 0, catCost: 0, catLines: 0, catMissing: 0 });
    const amt = parseFloat(j.total_invoice_amount || 0) / 1.1;
    const sent = truthy(j.invoice_sent) || Boolean(day(j.invoice_sent_stamp));
    const invoicedNow = Boolean(day(j.invoice_date)) && (j.status === 'Completed' || sent);
    if (invoicedNow) rec.invoiced += amt;
    if (isBase) {
      rec.status = j.status; rec.suburb = j.geo_city || ''; rec.completed = j.status === 'Completed' ? day(j.completion_date) || day(j.invoice_date) : null;
      if (!invoicedNow && j.status === 'Work Order') rec.toInvoice += amt;
    }
  }
  // Catalogue cost: each product line on the base job at its ServiceM8 purchase cost. Used for jobs with no
  // supplier order on file. Accessories, surcharges and deposit lines are skipped; a product with no cost is counted as missing.
  const baseByUuid = new Map();
  for (const j of allJobs) { const id = String(j.generated_job_id || ''); if (isActive(j) && out[id] && baseOf(j) === id) baseByUuid.set(j.uuid, id); }
  for (const m of allMaterials) {
    const id = baseByUuid.get(m.job_uuid);
    if (!id || !isActive(m)) continue;
    const qty = parseFloat(m.quantity) || 0;
    if (qty <= 0 || !classifyUnit(m.name || '')) continue;
    const cost = parseFloat(m.cost ?? m.displayed_cost ?? 0) || 0;
    const rec = out[id];
    rec.catLines += 1;
    if (cost > 0) rec.catCost += cost * qty; else rec.catMissing += 1;
  }
  for (const k of Object.keys(out)) {
    const r = out[k];
    r.catCost = Math.round(r.catCost * 100) / 100;
    if (!['Work Order', 'Completed'].includes(r.status)) { delete out[k]; continue; }
    r.invoiced = Math.round(r.invoiced * 100) / 100; r.toInvoice = Math.round(r.toInvoice * 100) / 100;
  }
  return out;
}

export function createReport(dataDir) {
  const dataPath = join(dataDir, 'report-data.json');
  const pricesPath = join(dataDir, 'report-prices.json');
  let data = { revenue: [], orders: [], register: [], units: [], updatedAt: null };
  let prices = {};
  let live = null;
  try { data = JSON.parse(readFileSync(dataPath, 'utf-8')); } catch {}
  try { prices = JSON.parse(readFileSync(pricesPath, 'utf-8')); } catch {}

  const rowsOf = (x) => (Array.isArray(x) ? x : Array.isArray(x?.rows) ? x.rows : null);

  function setLive({ allJobs, allMaterials }) {
    live = buildLive(allJobs, allMaterials);
  }

  function routes(app) {
    app.get('/api/report', (_req, res) => res.json({ ...data, prices, live }));

    // Weekly refresh. Accepts {revenue, orders, register, units?}, each a list or {rows}.
    app.post('/api/report/data', (req, res) => {
      const body = typeof req.body?.payload === 'string' ? JSON.parse(req.body.payload) : req.body;
      const revenue = rowsOf(body?.revenue); const orders = rowsOf(body?.orders); const register = rowsOf(body?.register);
      if (!revenue || !orders || !register) return res.status(400).json({ error: 'Need revenue, orders and register lists' });
      const units = rowsOf(body?.units) || data.units || [];
      data = { revenue, orders, register, units, updatedAt: new Date().toISOString() };
      writeFileSync(dataPath, JSON.stringify(data), 'utf-8');
      res.json({ ok: true, counts: { revenue: revenue.length, orders: orders.length, register: register.length, units: units.length } });
    });

    // David sets a unit price (register item) or order total (order-<job>).
    app.put('/api/report/prices/:id', (req, res) => {
      const id = String(req.params.id).slice(0, 80);
      const price = Number(req.body?.price);
      if (req.body?.price === null) { delete prices[id]; }
      else if (!Number.isFinite(price) || price < 0) return res.status(400).json({ error: 'Price must be a number' });
      else prices[id] = { price: Math.round(price * 100) / 100, at: new Date().toISOString() };
      writeFileSync(pricesPath, JSON.stringify(prices), 'utf-8');
      res.json({ ok: true, prices });
    });
  }

  return { routes, setLive };
}
