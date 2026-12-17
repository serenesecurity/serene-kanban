// Bill Sheet: when "Order Form Sent" is ticked on a Canbrax job, email accounts a
// ready to enter Xero bill (itemised lines, Canbrax cost prices, totals to check against).
//
// Railway variables:
//   RESEND_API_KEY      Resend key (same account as Invoice Check)
//   BILL_SHEET_FROM     e.g. "Serene Board <alerts@serenesecurity.com.au>" (Resend verified domain)
//   BILL_SHEET_TO       defaults to accounts@serenesecurity.com.au
//   BILL_SHEET_ENABLED  "true" to email accounts automatically. Anything else = off (tests still work).
import { readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { isCanbraxJob } from '../canbrax.js';
import { readCanbraxOrder, priceCanbraxOrder } from './orderform.js';
import { billSheetHtml, billSheetSubject, sendEmail } from './email.js';
import { readFinalOrderForm } from './finalform.js';
import { oneDriveConfigured, fetchOrderForm } from './onedrive.js';

const TEST_DOMAIN = /@serenesecurity\.com\.au$/i;

export function createBillSheets({ dataDir, sm8 }) {
  const statePath = join(dataDir, 'bill-sheets.json');
  let state = { baseline: false, jobs: {} };
  try { state = JSON.parse(readFileSync(statePath, 'utf-8')); } catch {}
  const save = () => writeFileSync(statePath, JSON.stringify(state), 'utf-8');

  const cfg = () => ({
    apiKey: process.env.RESEND_API_KEY,
    from: process.env.BILL_SHEET_FROM || process.env.ALERT_FROM,
    to: process.env.BILL_SHEET_TO || 'accounts@serenesecurity.com.au',
    enabled: process.env.BILL_SHEET_ENABLED === 'true',
  });

  // Newest Measure Matrix order form on the job that contains a Canbrax "Order Entry" sheet
  async function findOrderForm(jobUuid, jobNumber) {
    const files = (await sm8.fetchJobAttachments(jobUuid))
      .filter((a) => String(a.active) !== '0')
      .filter((a) => new RegExp(`^OrderSS${jobNumber}(-\\d+)?\\.xlsx$`, 'i').test(a.attachment_name || ''))
      .sort((a, b) => String(b.timestamp || b.edit_date).localeCompare(String(a.timestamp || a.edit_date)));
    const seen = new Set();
    for (const f of files) {
      if (seen.has(f.attachment_name)) continue; // older copies of the same file name
      seen.add(f.attachment_name);
      const order = readCanbraxOrder(await sm8.fetchAttachmentFile(f.uuid));
      if (order) return { order, name: f.attachment_name };
    }
    return null;
  }

  // The final order form (as emailed to Canbrax) from OneDrive: OrderSS[job].xlsx, plus -1, -2... if split
  async function buildFromOneDrive(jobNumber) {
    const names = [`OrderSS${jobNumber}.xlsx`, ...[1, 2, 3].map((n) => `OrderSS${jobNumber}-${n}.xlsx`)];
    const sheets = [];
    for (const name of names) {
      const buf = await fetchOrderForm(name);
      if (!buf) continue;
      const sheet = readFinalOrderForm(buf, jobNumber);
      if (sheet) sheets.push({ sheet, name });
    }
    if (!sheets.length) return null;
    if (sheets.length === 1) return { sheet: sheets[0].sheet, orderFile: sheets[0].name };
    const lines = sheets.flatMap((s) => s.sheet.lines);
    const subtotal = Math.round(lines.reduce((t, l) => t + (l.unit ?? 0) * l.qty, 0) * 100) / 100;
    const gst = Math.round(subtotal * 10) / 100;
    return {
      sheet: { ...sheets[0].sheet, lines, subtotal, gst, total: Math.round((subtotal + gst) * 100) / 100,
        missing: lines.filter((l) => l.unit === null).length,
        formTotal: sheets.reduce((t, s) => t + s.sheet.formTotal, 0) },
      orderFile: sheets.map((s) => s.name).join(', '),
    };
  }

  // allowFallback: when the OneDrive copy can't be found, price the ServiceM8 copy instead
  async function build(jobNumber, jobUuid, { allowFallback = true } = {}) {
    if (oneDriveConfigured()) {
      const final = await buildFromOneDrive(jobNumber);
      if (final) return final;
      if (!allowFallback) throw new Error(`OrderSS${jobNumber}.xlsx not found in OneDrive yet`);
    }
    const found = await findOrderForm(jobUuid, jobNumber);
    if (!found) throw new Error(`no Canbrax order form for job ${jobNumber} in OneDrive or ServiceM8`);
    return { sheet: { ...priceCanbraxOrder(found.order, jobNumber), source: 'servicem8' }, orderFile: found.name };
  }

  async function send(jobNumber, jobUuid, to, test, opts) {
    const c = cfg();
    if (!c.apiKey || !c.from) throw new Error('RESEND_API_KEY and BILL_SHEET_FROM need to be set in Railway');
    const { sheet, orderFile } = await build(jobNumber, jobUuid, opts);
    await sendEmail({
      apiKey: c.apiKey, from: c.from, to,
      subject: billSheetSubject(jobNumber, { test }),
      html: billSheetHtml(jobNumber, sheet, { test, orderFile }),
    });
    return sheet;
  }

  // Called after every ServiceM8 sync.
  // orderForms: Map(job uuid -> Order Form Sent timestamp). The first run only records a
  // baseline, so jobs already ticked before this went live are never emailed.
  let running = false;
  async function onSync(allJobs, orderForms, materialsByJob) {
    if (running) return;
    running = true;
    try { await processSync(allJobs, orderForms, materialsByJob); } finally { running = false; }
  }

  async function processSync(allJobs, orderForms, materialsByJob) {
    const byUuid = new Map(allJobs.map((j) => [j.uuid, j]));
    if (!state.baseline) {
      for (const uuid of orderForms.keys()) state.jobs[uuid] = { status: 'baseline' };
      state.baseline = true;
      save();
      return;
    }
    const c = cfg();
    for (const [uuid, ts] of orderForms) {
      const prev = state.jobs[uuid];
      if (prev && !(prev.status === 'error' && prev.tries < 3)) continue;
      const job = byUuid.get(uuid);
      if (!job || !isCanbraxJob(materialsByJob.get(uuid))) {
        state.jobs[uuid] = { status: 'not canbrax', ts };
        continue;
      }
      const jobNumber = job.generated_job_id;
      if (!c.enabled) {
        state.jobs[uuid] = { status: 'skipped (BILL_SHEET_ENABLED off)', jobNumber, ts };
        continue;
      }
      try {
        const sheet = await send(jobNumber, uuid, c.to, false, { allowFallback: (prev?.tries || 0) >= 2 });
        state.jobs[uuid] = { status: 'sent', jobNumber, ts, at: new Date().toISOString(), total: sheet.total };
        const missing = sheet.missing ? ` ${sheet.missing} line(s) still need a price.` : '';
        await sm8.addJobNote(uuid, `Bill Sheet emailed to ${c.to} (Canbrax, $${sheet.total.toFixed(2)} incl. GST).${missing}`).catch(() => {});
      } catch (err) {
        console.error(`Bill Sheet job ${jobNumber}:`, err.message);
        // Retried on the next syncs, up to 3 tries in total
        state.jobs[uuid] = { status: 'error', jobNumber, ts, error: err.message, tries: (prev?.tries || 0) + 1 };
      }
      save();
    }
  }

  function routes(app) {
    // Send test Bill Sheets: /admin/bill-sheet/test?jobs=1690,2257&to=david@serenesecurity.com.au
    app.get('/admin/bill-sheet/test', async (req, res) => {
      const to = String(req.query.to || 'david@serenesecurity.com.au').trim();
      if (!TEST_DOMAIN.test(to)) return res.status(400).send('Tests can only go to a serenesecurity.com.au address.');
      const jobs = String(req.query.jobs || '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 20);
      if (!jobs.length) return res.status(400).send('Add ?jobs=1690,2257');
      const results = [];
      for (const n of jobs) {
        try {
          const job = await sm8.fetchJobByNumber(n);
          if (!job) throw new Error('job not found in ServiceM8');
          const sheet = await send(n, job.uuid, to, true);
          results.push(`Job ${n}: sent ($${sheet.total.toFixed(2)} incl. GST${sheet.missing ? `, ${sheet.missing} line(s) need a price` : ''})`);
        } catch (err) {
          results.push(`Job ${n}: NOT sent, ${err.message}`);
        }
      }
      res.type('text/plain').send(`Bill Sheet tests to ${to}\n\n${results.join('\n')}`);
    });

    // Preview in the browser, nothing sent: /admin/bill-sheet/preview/1690
    app.get('/admin/bill-sheet/preview/:job', async (req, res) => {
      try {
        const job = await sm8.fetchJobByNumber(req.params.job);
        if (!job) return res.status(404).send('Job not found');
        const { sheet, orderFile } = await build(req.params.job, job.uuid);
        res.send(billSheetHtml(req.params.job, sheet, { test: true, orderFile }));
      } catch (err) {
        res.status(500).type('text/plain').send(err.message);
      }
    });

    app.get('/admin/bill-sheet/status', (_req, res) => {
      const c = cfg();
      const recent = Object.values(state.jobs).filter((j) => j && j.status !== 'baseline' && j.status !== 'not canbrax');
      res.json({ enabled: c.enabled, to: c.to, emailReady: Boolean(c.apiKey && c.from), recent: recent.slice(-30) });
    });
  }

  return { onSync, routes };
}
