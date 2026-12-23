// Client directory: ServiceM8 contacts joined to their jobs, used to match and suggest
// people on callbacks. Jobs and companies come from the board sync, so only the two contact
// tables are fetched here: in full once, then just the records changed since the last look.
import { shiftEditDate, maxEditDate } from './sync.js';
import { cleanPhone, digits, phoneKey } from './phone.js';

const REFRESH_AFTER_MS = 2 * 60 * 1000;
const FULL_EVERY_MS = 6 * 60 * 60 * 1000;
const RETRY_AFTER_MS = 60 * 1000;
const OVERLAP_MS = 2 * 60 * 1000;
const TABLES = ['companycontact', 'jobcontact'];
const MAX_RESULTS = 6;

const OPEN_STATUSES = new Set(['Quote', 'Work Order']);
const jobRank = (j) => (OPEN_STATUSES.has(j.status) ? 2 : j.status === 'Completed' ? 1 : 0);
const jobNum = (j) => parseInt(j.generated_job_id, 10) || 0;
const isSuffix = (j) => /[A-Za-z]$/.test(j.generated_job_id);
const words = (s) => String(s || '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

// getStore() returns { jobs: Map, companies: Map } of raw ServiceM8 records from the sync
export function createPeople({ sm8, getStore }) {
  const store = {};     // table -> Map(uuid -> record)
  const lastEdit = {};  // table -> max edit_date seen
  let fullAt = 0;
  let checkedAt = 0;
  let failedAt = 0;
  let inFlight = null;
  let index = { list: [], jobs: [], byNumber: new Map(), peopleByJob: new Map() };

  async function load() {
    const doFull = !fullAt || Date.now() - fullAt > FULL_EVERY_MS;
    const results = await Promise.all(TABLES.map((t) => {
      if (doFull) return sm8.fetchTable(t);
      const since = lastEdit[t] && shiftEditDate(lastEdit[t], OVERLAP_MS);
      return since ? sm8.fetchChangedSince(t, since) : sm8.fetchTable(t);
    }));
    results.forEach((rows, i) => {
      const t = TABLES[i];
      if (!Array.isArray(rows)) throw new Error(`Unexpected ${t} response`);
      if (doFull || !store[t]) store[t] = new Map();
      for (const r of rows) store[t].set(r.uuid, r);
      const max = maxEditDate(rows);
      if (doFull || max > (lastEdit[t] || '')) lastEdit[t] = max;
    });
    if (doFull) fullAt = Date.now();
    checkedAt = Date.now();
    build();
  }

  // Never throws: on failure the last good copy stays in use
  function refresh() {
    if (inFlight) return inFlight;
    // Contacts can load before the first board sync has any jobs to join them to
    if (fullAt && !index.jobs.length && getStore().jobs.size) build();
    if (Date.now() - checkedAt < REFRESH_AFTER_MS || Date.now() - failedAt < RETRY_AFTER_MS) return Promise.resolve();
    inFlight = load()
      .catch((err) => { failedAt = Date.now(); console.error('Contact refresh failed:', err.message); })
      .finally(() => { inFlight = null; });
    return inFlight;
  }

  function build() {
    const { jobs: jobMap, companies } = getStore();
    const active = (r) => String(r.active) !== '0';
    const jobs = [...jobMap.values()].filter((j) => active(j) && j.generated_job_id && j.generated_job_id !== 'SAMPLE');
    const byNumber = new Map(jobs.map((j) => [String(j.generated_job_id).toUpperCase(), j]));
    const jobsByCompany = new Map();
    for (const j of jobs) {
      if (!jobsByCompany.has(j.company_uuid)) jobsByCompany.set(j.company_uuid, []);
      jobsByCompany.get(j.company_uuid).push(j);
    }

    // One entry per person per client. The same person appears on the client and on each job.
    const people = new Map();
    const peopleByJob = new Map();
    const add = (c, companyUuid, job) => {
      if (!companyUuid) return;
      const company = companies.get(companyUuid)?.name || '';
      const own = [c.first, c.last].filter(Boolean).join(' ').trim();
      const phones = [...new Set([c.mobile, c.phone].map(cleanPhone).filter(Boolean))];
      const email = String(c.email || '').toLowerCase().trim();
      if (!own && !phones.length && !email) return;
      const key = `${companyUuid}|${(own || company).toLowerCase()}|${digits(phones[0]) || email}`;
      let p = people.get(key);
      if (!p) {
        p = { company_uuid: companyUuid, company, name: own, email, phones: [], ownJobs: new Set() };
        people.set(key, p);
      }
      if (!p.email) p.email = email;
      for (const n of phones) if (!p.phones.includes(n)) p.phones.push(n);
      if (job) {
        p.ownJobs.add(job);
        if (!peopleByJob.has(job.uuid)) peopleByJob.set(job.uuid, []);
        peopleByJob.get(job.uuid).push({ person: p, type: c.type });
      }
    };
    for (const c of store.companycontact.values()) if (active(c)) add(c, c.company_uuid);
    for (const c of store.jobcontact.values()) {
      const job = active(c) && jobMap.get(c.job_uuid);
      if (job && byNumber.get(String(job.generated_job_id).toUpperCase()) === job) add(c, job.company_uuid, job);
    }

    // Clients saved without any contact can still be found by name
    const hasPerson = new Set([...people.values()].map((p) => p.company_uuid));
    for (const c of companies.values()) {
      if (!active(c) || !c.name || hasPerson.has(c.uuid)) continue;
      people.set(c.uuid, { company_uuid: c.uuid, company: c.name, name: '', email: '', phones: [], ownJobs: new Set() });
    }

    const list = [...people.values()];
    for (const p of list) {
      p.keys = p.phones.map(phoneKey).filter(Boolean);
      p.words = words(`${p.name} ${p.company}`);
      // Their own jobs if they are on any (a property manager's client has many), else the client's
      const theirs = p.ownJobs.size ? [...p.ownJobs] : jobsByCompany.get(p.company_uuid) || [];
      // Best guess at the job they are calling about: newest open one, invoices like 2264A last
      p.job = theirs.reduce((best, j) => (!best
        || jobRank(j) - jobRank(best) || isSuffix(best) - isSuffix(j) || jobNum(j) - jobNum(best)) > 0 ? j : best, null);
    }
    index = { list, jobs, byNumber, peopleByJob };
  }

  const summary = (j) => j && {
    jobId: j.generated_job_id,
    address: (j.job_address || '').split('\n')[0],
    status: j.status || '',
  };
  const result = (p, job) => ({
    name: p?.name || p?.company || '',
    company: p?.company || '',
    phone: p?.phones[0] || '',
    job: summary(job) || null,
  });

  // The person to ring about a job: its job contact, then billing, then the client's contact
  function personForJob(job) {
    const on = index.peopleByJob.get(job.uuid) || [];
    const pick = (list) => list.find((p) => p.phones.length) || list[0];
    return pick(on.filter((x) => x.type === 'JOB').map((x) => x.person))
      || pick(on.map((x) => x.person))
      || pick(index.list.filter((p) => p.company_uuid === job.company_uuid))
      || null;
  }

  function searchPeople(score) {
    const hits = [];
    for (const p of index.list) {
      const s = score(p);
      if (s) hits.push({ p, s });
    }
    hits.sort((a, b) => b.s - a.s
      || (b.p.job ? jobRank(b.p.job) : -1) - (a.p.job ? jobRank(a.p.job) : -1)
      || (b.p.job ? jobNum(b.p.job) : 0) - (a.p.job ? jobNum(a.p.job) : 0));
    // The same number is often saved twice under slightly different names
    const seen = new Set();
    const out = [];
    for (const { p } of hits) {
      const id = p.keys[0] || `${p.name}|${p.company}`;
      if (seen.has(id)) continue;
      seen.add(id);
      out.push(result(p, p.job));
      if (out.length === MAX_RESULTS) break;
    }
    return out;
  }

  // Suggestions for what has been typed so far in one field of the form
  async function search(field, query) {
    const refreshing = refresh();
    if (!index.list.length) await refreshing; // first use: nothing to show until it loads
    const q = String(query || '').trim().slice(0, 100);

    if (field === 'name') {
      const typed = words(q);
      if (typed.join('').length < 2) return [];
      return searchPeople((p) => {
        if (!typed.every((t) => p.words.some((w) => w.startsWith(t)))) return 0;
        return p.words[0].startsWith(typed[0]) ? 2 : 1; // first name first
      });
    }
    if (field === 'phone') {
      let d = digits(q);
      if (d.startsWith('61')) d = '0' + d.slice(2).replace(/^0/, '');
      if (d.length < 4) return [];
      return searchPeople((p) => {
        const nums = p.phones.map(digits);
        return nums.some((n) => n.startsWith(d)) ? 2 : nums.some((n) => n.includes(d)) ? 1 : 0;
      });
    }
    if (field === 'job') {
      const n = q.replace(/^#/, '').toUpperCase();
      if (!/^\d{2,6}[A-Z]?$/.test(n)) return [];
      return index.jobs
        .filter((j) => String(j.generated_job_id).toUpperCase().startsWith(n))
        .sort((a, b) => (String(b.generated_job_id).toUpperCase() === n) - (String(a.generated_job_id).toUpperCase() === n)
          || jobNum(b) - jobNum(a) || isSuffix(a) - isSuffix(b))
        .slice(0, MAX_RESULTS)
        .map((j) => result(personForJob(j) || { name: '', company: getStore().companies.get(j.company_uuid)?.name || '', phones: [] }, j));
    }
    return [];
  }

  return {
    search,
    personForJob,
    async list() { await refresh(); return index.list; },
    // Any job in ServiceM8 by number, including completed ones that are off the board
    findJob(number) {
      const n = String(number).toUpperCase();
      for (const j of getStore().jobs.values()) {
        if (String(j.active) !== '0' && String(j.generated_job_id || '').toUpperCase() === n) return j;
      }
      return null;
    },
  };
}
