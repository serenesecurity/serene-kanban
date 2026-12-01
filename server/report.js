// Weekly KPI report.
// The Monday refresh (Claude, via Make.com) posts the week's data here with the API key.
// David's own prices for estimated or unpriced items are saved separately and applied on the page.
import { readFileSync, writeFileSync } from 'fs';
import { join } from 'path';

export function createReport(dataDir) {
  const dataPath = join(dataDir, 'report-data.json');
  const pricesPath = join(dataDir, 'report-prices.json');
  let data = { revenue: [], orders: [], register: [], units: [], updatedAt: null };
  let prices = {};
  try { data = JSON.parse(readFileSync(dataPath, 'utf-8')); } catch {}
  try { prices = JSON.parse(readFileSync(pricesPath, 'utf-8')); } catch {}

  const rowsOf = (x) => (Array.isArray(x) ? x : Array.isArray(x?.rows) ? x.rows : null);

  function routes(app) {
    app.get('/api/report', (_req, res) => res.json({ ...data, prices }));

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

  return { routes };
}
