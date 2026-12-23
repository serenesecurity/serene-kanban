const VALID_STATUSES = new Set(['Quote', 'Work Order']);

// The big tables are kept in memory and refreshed incrementally: each sync asks ServiceM8
// only for records edited since the last one (a few KB instead of ~13 MB), which keeps us
// well clear of ServiceM8 rate limits. A full download runs on startup and every 6 hours.
const FULL_SYNC_EVERY_MS = 6 * 60 * 60 * 1000;
const OVERLAP_MS = 2 * 60 * 1000; // re-fetch a 2-minute overlap so same-second edits aren't missed

const TABLES = [
  { key: 'jobs', table: 'job', full: (sm8) => sm8.fetchAllJobs() },
  { key: 'companies', table: 'company', full: (sm8) => sm8.fetchAllCompanies() },
  { key: 'materials', table: 'jobmaterial', full: (sm8) => sm8.fetchAllJobMaterials() },
  { key: 'checklists', table: 'JobChecklist', full: (sm8) => sm8.fetchAllJobChecklists() },
];

// 'YYYY-MM-DD HH:MM:SS' minus ms, same format (treated as naive time, no timezone shift)
export function shiftEditDate(editDate, ms) {
  const d = new Date(editDate.replace(' ', 'T') + 'Z');
  if (isNaN(d)) return null;
  return new Date(d.getTime() - ms).toISOString().slice(0, 19).replace('T', ' ');
}

export function maxEditDate(rows) {
  let max = '';
  for (const r of rows) if (r.edit_date && r.edit_date > max) max = r.edit_date;
  return max;
}

export function createSyncManager(sm8, cache, sse, onRaw, onOrderForms) {
  let syncing = false;
  const store = {};       // key → Map(uuid → record)
  const lastEdit = {};    // key → max edit_date seen
  let lastFullAt = 0;

  async function refreshTables() {
    const doFull = !lastFullAt || Date.now() - lastFullAt > FULL_SYNC_EVERY_MS;
    let changed = 0;
    await Promise.all(TABLES.map(async ({ key, table, full }) => {
      if (doFull || !store[key]) {
        const rows = await full(sm8);
        store[key] = new Map(rows.map((r) => [r.uuid, r]));
        lastEdit[key] = maxEditDate(rows);
        return;
      }
      const since = lastEdit[key] ? shiftEditDate(lastEdit[key], OVERLAP_MS) : null;
      const rows = since ? await sm8.fetchChangedSince(table, since) : await full(sm8);
      if (!Array.isArray(rows)) throw new Error(`Unexpected ${table} response`);
      for (const r of rows) store[key].set(r.uuid, r);
      const max = maxEditDate(rows);
      if (max > (lastEdit[key] || '')) lastEdit[key] = max;
      changed += rows.length;
    }));
    if (doFull) lastFullAt = Date.now();
    return { mode: doFull ? 'full' : 'incremental', changed };
  }

  async function fullSync() {
    if (syncing) return;
    syncing = true;

    try {
      const [refresh, queues] = await Promise.all([refreshTables(), sm8.fetchAllQueues()]);
      const allJobs = [...store.jobs.values()];
      const companies = [...store.companies.values()];
      const allMaterials = [...store.materials.values()];
      const allChecklists = [...store.checklists.values()];
      console.log(`[sync] ${refresh.mode}${refresh.mode === 'incremental' ? ` (${refresh.changed} changed)` : ''}: jobs=${allJobs.length} materials=${allMaterials.length} checklists=${allChecklists.length}`);

      try { onRaw?.({ allJobs, allMaterials }); } catch (err) { console.error('Report live data error:', err.message); }

      const companyMap = new Map();
      for (const c of companies) {
        companyMap.set(c.uuid, c.name || '');
      }

      const queueMap = new Map();
      for (const q of queues) {
        queueMap.set(q.uuid, q.name);
      }

      // Group materials by job_uuid
      const materialsMap = new Map();
      for (const m of allMaterials) {
        if (!m.job_uuid) continue;
        if (!materialsMap.has(m.job_uuid)) materialsMap.set(m.job_uuid, []);
        materialsMap.get(m.job_uuid).push({
          name: m.name || '',
          quantity: parseFloat(m.quantity) || 0,
          price: parseFloat(m.price) || 0,
          active: String(m.active) !== '0',
          edit_date: m.edit_date || '',
        });
      }

      // Extract "Order Form Sent" completion dates per job
      const orderFormMap = new Map();
      for (const cl of allChecklists) {
        if (!cl.job_uuid) continue;
        const name = (cl.name || '').toLowerCase();
        if (!name.startsWith('order form sent')) continue;
        const ts = cl.completed_timestamp;
        if (!ts || ts.startsWith('0000')) continue;
        const existing = orderFormMap.get(cl.job_uuid);
        if (!existing || ts > existing) orderFormMap.set(cl.job_uuid, ts);
      }

      // Bill Sheets: react to newly ticked "Order Form Sent" checklists (never blocks the board)
      if (onOrderForms) {
        Promise.resolve(onOrderForms(allJobs, orderFormMap, materialsMap))
          .catch((err) => console.error('Bill Sheet error:', err.message));
      }

      // Build suffix amount map: base job number → sum of suffix job amounts (e.g. 1369A → added to 1369)
      const suffixAmountMap = new Map();
      for (const j of allJobs) {
        const id = j.generated_job_id || '';
        if (/^\d+[A-Za-z]+$/.test(id)) {
          const base = id.replace(/[A-Za-z]+$/, '');
          const amt = parseFloat(j.total_invoice_amount || 0);
          suffixAmountMap.set(base, (suffixAmountMap.get(base) || 0) + amt);
        }
      }

      // Base job number → true only if every suffix job (e.g. 2264A, 2264B) has a zero balance
      const suffixPaidMap = new Map();
      for (const j of allJobs) {
        const id = j.generated_job_id || '';
        if (/^\d+[A-Za-z]+$/.test(id)) {
          const base = id.replace(/[A-Za-z]+$/, '');
          const total = parseFloat(j.total_invoice_amount || 0);
          const paid = parseFloat(j.payment_amount || 0);
          const zeroBalance = total > 0 && total - paid <= 0.01;
          suffixPaidMap.set(base, (suffixPaidMap.get(base) ?? true) && zeroBalance);
        }
      }

      const jobs = allJobs
        .filter((j) => VALID_STATUSES.has(j.status))
        .map((j) => {
          const suffixAmt = suffixAmountMap.get(j.generated_job_id || '') || 0;
          return {
            ...j,
            company_name: companyMap.get(j.company_uuid) || '',
            queue_name: queueMap.get(j.queue_uuid) || '',
            materials: materialsMap.get(j.uuid) || [],
            order_form_sent_date: orderFormMap.get(j.uuid) || null,
            total_invoice_amount_combined: parseFloat(j.total_invoice_amount || 0) + suffixAmt,
            suffix_paid: suffixPaidMap.get(j.generated_job_id || '') === true,
          };
        });

      const orderedQueues = queues
        .sort((a, b) => (a.sort_order ?? 999) - (b.sort_order ?? 999))
        .map((q) => ({ uuid: q.uuid, name: q.name }));

      cache.save({ jobs, queues: orderedQueues });
      sse.broadcast('sync_complete', { jobCount: jobs.length });
    } finally {
      syncing = false;
    }
  }

  // Every job and client, including those not on the board
  const getStore = () => ({ jobs: store.jobs || new Map(), companies: store.companies || new Map() });

  return { fullSync, getStore };
}
