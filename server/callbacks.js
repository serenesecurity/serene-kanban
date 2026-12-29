// Callbacks: one list of clients waiting on a call back from David.
// Items arrive three ways:
//   1. Make.com (forwarded email via mailhook) -> POST /api/callbacks/intake with x-api-key
//   2. iPhone Shortcut / any machine            -> same endpoint
//   3. "+ Add Callback" on the board            -> POST /api/callbacks
// Each item is matched against ServiceM8 contacts and open jobs so David
// sees the client's jobs (with links) on the card.
import { readFileSync, writeFileSync } from 'fs';
import { randomUUID } from 'crypto';
import { join } from 'path';
import { enquiryText, parseEnquiry } from './enquiry.js';
import { cleanPhone, digits, formatPhone, phoneKey } from './phone.js';

const EMAIL_RE = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/;
// Australian numbers: 04xx xxx xxx, +61 4xx xxx xxx, (07) xxxx xxxx, 07 xxxx xxxx
const PHONE_RE = /(?:\+?61[\s-]?(?:\(0\)\s?)?|\(0|0)[2-478]\)?(?:[\s-]?\d){8}/g;
// Invisible characters the iPhone adds around copied numbers
const INVISIBLE_RE = /[\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/g;
const JOB_RE = /(?:job\s*(?:no\.?|number|#)?\s*|#)(\d{2,6}[A-Za-z]?)\b/gi;

// Pull the original sender out of a forwarded email body.
// Looks for the first "From:" header line inside the text.
export function parseForwarded(text = '') {
  const m = String(text).match(/^\s*>?\s*\*?From:\*?\s*(.+)$/im);
  if (!m) return null;
  const line = m[1].trim();
  const email = (line.match(EMAIL_RE) || [])[0] || '';
  let name = line.replace(/<[^>]*>/, '').replace(EMAIL_RE, '').replace(/[\[\]"'()]/g, '').replace(/mailto:/i, '').trim();
  if (!name || name.includes('@')) name = '';
  return { name, email: email.toLowerCase() };
}

// Where the forwarded email begins: Gmail and iPhone add a marker line, Outlook puts a line of
// underscores (or nothing) above the original From / Sent / To block.
const FORWARD_START_RE = /^-{2,}\s*Forwarded message\s*-{2,}|^Begin forwarded message:|^-{2,}\s*Original Message|^(?:_{5,}\s*\n\s*)?\*?From:\*?\s.+\n\s*\*?(?:Sent|Date|To|Subject):/im;
const HEADER_LINE_RE = /^\s*\*?(From|Sent|Date|To|Cc|Subject|Reply-To|Importance):\*?(\s|$)/i;
const MARKER_LINE_RE = /^\s*-{2,}\s*(Forwarded message|Original Message)|^Begin forwarded message:|^\s*_{5,}\s*$/i;
const OLDER_REPLY_RE = /^On .+wrote:\s*$|^_{5,}|^-{2,}\s*Original Message|^\*?From:\*?\s.+\n\s*\*?(?:Sent|Date|To):/im;
const SIGN_OFF_RE = /^\s*(?:(?:kind|warm|best|many)\s+)?(?:regards|thanks|cheers)\b[\s,.!]*$|^\s*Sent from my |^\s*Get Outlook for /im;

// First line of our own email signature, which Outlook puts above the forwarded email
const OWN_SIGNATURE_RE = /^\s*David Diggins\s*$|^.*(?:Serene Security Pty Ltd|@serenesecurity\.com\.au|www\.serenesecurity\.com\.au)/im;
const OWN_DOMAIN = '@serenesecurity.com.au';
// Our own names, which forwarded emails carry as the sender
const OWN_NAME_RE = /^(?:serene security(?: pty ltd)?|david(?: diggins)?)$/i;
const UNKNOWN_NAME_RE = /^Unknown (?:caller|sender)$/;

// Strip forwarding headers and quoted history so the card shows the client's words.
export function cleanMessage(text = '') {
  // Outlook writes links as 0400 000 000<tel:+61400000000>, keep just the readable part
  let t = String(text).replace(/\r/g, '').replace(/<(?:tel|mailto):[^>\n]*>/gi, '');
  let note = '';
  // iPhone quotes the whole forwarded email with "> "
  if (/^Begin forwarded message:/im.test(t)) t = t.replace(/^> ?/gm, '');
  const fwd = t.search(FORWARD_START_RE);
  if (fwd >= 0) {
    note = t.slice(0, fwd).trim();
    for (const re of [SIGN_OFF_RE, OWN_SIGNATURE_RE]) {
      const at = note.search(re);
      if (at >= 0) note = note.slice(0, at).trim();
    }
    const lines = t.slice(fwd).split('\n');
    while (lines.length && (!lines[0].trim() || MARKER_LINE_RE.test(lines[0]) || HEADER_LINE_RE.test(lines[0]))) lines.shift();
    t = lines.join('\n');
  }
  // Cut at the start of older quoted replies
  const cut = t.search(OLDER_REPLY_RE);
  if (cut > 0) t = t.slice(0, cut);
  t = t.split('\n').filter((l) => !HEADER_LINE_RE.test(l)).join('\n');
  t = t.replace(/\n{3,}/g, '\n\n').trim();
  if (note) t = `[Your note] ${note}\n\n${t}`.trim();
  return t.slice(0, 1500);
}

export function findPhones(text = '') {
  const seen = new Set();
  const out = [];
  for (const m of String(text).matchAll(PHONE_RE)) {
    const k = phoneKey(m[0]);
    if (k && !seen.has(k)) { seen.add(k); out.push(formatPhone(m[0])); }
  }
  return out;
}

export function findJobNumbers(text = '') {
  return [...new Set([...String(text).matchAll(JOB_RE)].map((m) => m[1].toUpperCase()))];
}

function brisbaneNow() {
  return new Date().toLocaleString('en-AU', { timeZone: 'Australia/Brisbane', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
}

export function createCallbacks({ dataDir, sm8, cache, sse, people, ownEmails = [], ownPhones = [] }) {
  const path = join(dataDir, 'callbacks.json');
  let data = { items: [] };
  try { data = JSON.parse(readFileSync(path, 'utf-8')); } catch {}
  const save = () => writeFileSync(path, JSON.stringify(data), 'utf-8');
  // Cards made before lead emails were understood: give them the client's name and request
  function tidyEnquiries() {
    let changed = false;
    for (const i of data.items) {
      if (i.doneAt) continue;
      for (const msg of i.messages || []) {
        const e = msg.source === 'email' && parseEnquiry(msg.text);
        if (!e || !e.want) continue;
        if (e.name && OWN_NAME_RE.test(i.name)) i.name = e.name;
        msg.text = enquiryText(e, i.jobs?.length > 0);
        changed = true;
      }
    }
    if (changed) save();
  }
  try { tidyEnquiries(); } catch (err) { console.error('Callback tidy failed:', err.message); }
  const own = new Set(ownEmails.map((e) => e.toLowerCase().trim()).filter(Boolean));
  const isOwn = (email) => own.has(email) || email.endsWith(OWN_DOMAIN);
  const ownPhoneKeys = new Set(ownPhones.map(phoneKey).filter(Boolean));

  function jobSummary(j) {
    return {
      uuid: j.uuid,
      jobId: j.generated_job_id || '',
      address: (j.job_address || '').split('\n')[0],
      status: j.status || '',
      queue: j.queue_name || '',
    };
  }

  // Check phone numbers typed on the board. Numbers already on the card are always fine.
  function parsePhones(list, current = []) {
    if (!Array.isArray(list) || list.length > 10) return { error: 'Check the phone number' };
    const phones = [];
    for (const raw of list) {
      const p = String(raw || '').replace(INVISIBLE_RE, '').trim();
      if (!p) continue;
      const phone = current.includes(p) ? p : cleanPhone(p);
      if (!phone) return { error: `Check the number: ${p.slice(0, 40)}` };
      if (!phones.includes(phone)) phones.push(phone);
    }
    return { phones };
  }

  // Turn typed job numbers into the job details shown on the card
  function parseJobs(list, current = []) {
    if (!Array.isArray(list) || list.length > 20) return { error: 'Check the job number' };
    const jobs = [];
    for (const raw of list) {
      const n = String(raw || '').replace('#', '').trim().toUpperCase();
      if (!n) continue;
      const same = (id) => String(id).toUpperCase() === n;
      const found = cache.getJobs().find((j) => same(j.generated_job_id)) || people.findJob(n);
      const job = found ? jobSummary(found) : current.find((j) => same(j.jobId));
      if (!job) return { error: `Job #${n.slice(0, 20)} was not found` };
      if (!jobs.some((j) => j.uuid === job.uuid)) jobs.push(job);
    }
    return { jobs };
  }

  async function match({ email, phones, text }) {
    const jobs = cache.getJobs().filter((j) => j.generated_job_id && j.generated_job_id !== 'SAMPLE');
    let contact = null;
    try {
      const list = await people.list();
      const keys = phones.map(phoneKey).filter(Boolean);
      contact =
        (email && list.find((c) => c.email && c.email === email)) ||
        list.find((c) => c.keys.some((k) => keys.includes(k))) ||
        null;
    } catch (err) {
      console.error('Callback contact lookup failed:', err.message);
    }

    const mentioned = findJobNumbers(text);
    const byNumber = jobs.filter((j) => mentioned.includes(String(j.generated_job_id).toUpperCase()));
    const companyUuid = contact?.company_uuid || byNumber[0]?.company_uuid || '';
    const clientJobs = companyUuid ? jobs.filter((j) => j.company_uuid === companyUuid) : [];

    // Mentioned jobs first, then the rest of the client's open jobs
    const ordered = [...byNumber, ...clientJobs.filter((j) => !byNumber.includes(j))];
    return {
      contact,
      company: contact?.company || byNumber[0]?.company_name || '',
      jobs: ordered.slice(0, 8).map(jobSummary),
      mentioned: byNumber.map(jobSummary),
      pinnedJob: byNumber.length === 1 ? byNumber[0] : clientJobs.length === 1 ? clientJobs[0] : null,
    };
  }

  async function noteOnJob(job, line) {
    if (!job || process.env.CALLBACK_SM8_NOTES === 'off') return;
    try {
      await sm8.addJobNote(job.uuid, line);
    } catch (err) {
      console.error('Callback job note failed:', err.message);
    }
  }

  // chosen: phones and jobs already checked by the board's own form
  async function intake(body, chosen = {}) {
    let source = ['email', 'sms', 'call', 'manual', 'proposal'].includes(body.source) ? body.source : 'email';
    // A key (e.g. proposal:<job uuid>) means "only ever one card for this".
    const key = String(body.key || '').trim();
    if (key) {
      const already = data.items.find((i) => (i.keys || []).includes(key));
      if (already) return { item: already, merged: true, duplicate: true };
    }
    let rawText = String(body.text || body.message || '').replace(INVISIBLE_RE, '');
    if (body.phone) body = { ...body, phone: String(body.phone).replace(INVISIBLE_RE, '') };
    // Clipboard holding only a phone number = a missed call copied from Recents
    if (source !== 'email' && /^[\s+()\d-]+$/.test(rawText) && phoneKey(rawText)) {
      body = { ...body, phone: body.phone || rawText.trim() };
      rawText = '';
      source = 'call';
    }
    const subject = String(body.subject || '').replace(/^\s*(fwd?|fw):\s*/i, '').trim();

    // Who is it really from? Forwarded header wins over the forwarder.
    let name = String(body.name || body.from_name || '').trim();
    let email = String(body.email || body.from_email || '').toLowerCase().trim();
    const fwd = parseForwarded(rawText);
    if (fwd && (fwd.email || fwd.name) && !isOwn(fwd.email)) {
      // Some emails show only the client's address. Never leave the forwarder's name on their card.
      const forwardedByUs = isOwn(email) || OWN_NAME_RE.test(name);
      if (fwd.email) email = fwd.email;
      if (fwd.name) name = fwd.name;
      else if (forwardedByUs) name = String(body.name || '').trim();
    }
    const message = cleanMessage(rawText);
    if (isOwn(email)) {
      // Sent by our own system (e.g. a Facebook lead alert), so the client is in the message
      email = (message.match(new RegExp(EMAIL_RE, 'g')) || []).map((e) => e.toLowerCase()).find((e) => !isOwn(e)) || '';
      name = String(body.name || '').trim();
    }
    const enquiry = source === 'email' ? parseEnquiry(message) : null;
    if (enquiry?.name) name = enquiry.name;
    const phones = [...new Set([...(chosen.phones || []), ...[body.phone, ...findPhones(message)].filter(Boolean).map(formatPhone)])]
      .filter((p) => !ownPhoneKeys.has(phoneKey(p)));

    const m = await match({ email, phones, text: `${subject}\n${message}` });
    // Jobs picked on the form are the ones the call is about, so show only
    // those, plus any the note mentions
    if (chosen.jobs?.length) {
      m.jobs = [...chosen.jobs, ...m.mentioned.filter((j) => !chosen.jobs.some((c) => c.uuid === j.uuid))];
      m.pinnedJob = chosen.jobs.length === 1 ? chosen.jobs[0] : null;
      const job = people.findJob(chosen.jobs[0].jobId);
      if (!m.contact && job && !name && !phones.length) m.contact = people.personForJob(job);
    }
    if (!name) name = m.contact?.name || m.company || '';
    if (!phones.length && m.contact?.phones?.length) phones.push(m.contact.phones[0]);

    // The client's own number first, ahead of any others mentioned in the message
    const theirs = new Set(m.contact?.keys || []);
    phones.sort((a, b) => theirs.has(phoneKey(b)) - theirs.has(phoneKey(a)));

    const entry = { at: new Date().toISOString(), source, subject, text: enquiry?.want ? enquiryText(enquiry, m.jobs.length > 0) : message };

    // Same person already waiting? Add to their card instead of a new one.
    const keyPhones = phones.map(phoneKey).filter(Boolean);
    const existing = data.items.find((i) => !i.doneAt && (
      (email && i.email === email) ||
      (keyPhones.length && i.phones.some((p) => keyPhones.includes(phoneKey(p))))
    ));
    if (existing) {
      existing.messages.push(entry);
      existing.updatedAt = entry.at;
      if (name && (OWN_NAME_RE.test(existing.name) || UNKNOWN_NAME_RE.test(existing.name))) existing.name = name;
      for (const p of phones) if (!existing.phones.some((x) => phoneKey(x) === phoneKey(p))) existing.phones.push(p);
      if (!existing.jobs.length && m.jobs.length) existing.jobs = m.jobs;
      else for (const j of chosen.jobs || []) if (!existing.jobs.some((x) => x.uuid === j.uuid)) existing.jobs.push(j);
      if (key) existing.keys = [...(existing.keys || []), key];
      save();
      sse.broadcast('callback_updated', existing);
      return { item: existing, merged: true };
    }

    const item = {
      id: randomUUID(),
      name: name || email || (phones[0] ? 'Unknown caller' : 'Unknown sender'),
      company: m.company,
      email,
      phones,
      known: Boolean(m.contact || m.jobs.length),
      jobs: m.jobs,
      messages: [entry],
      createdAt: entry.at,
      updatedAt: entry.at,
      doneAt: null,
      outcome: '',
      keys: key ? [key] : [],
    };
    data.items.push(item);
    save();
    sse.broadcast('callback_added', item);
    if (source !== 'proposal') await noteOnJob(m.pinnedJob, `Callback requested ${brisbaneNow()} (${source}). See Callbacks on Serene Board.`);
    return { item, merged: false };
  }

  // Close a keyed card when the reason for it goes away (e.g. proposal opened).
  function resolve(key, outcome) {
    const item = data.items.find((i) => !i.doneAt && (i.keys || []).includes(key));
    if (!item) return null;
    const onlyAuto = item.messages.every((msg) => msg.source === 'proposal');
    if (onlyAuto) {
      item.doneAt = new Date().toISOString();
      item.outcome = outcome;
    } else {
      item.messages.push({ at: new Date().toISOString(), source: 'proposal', subject: '', text: outcome });
      item.updatedAt = new Date().toISOString();
    }
    save();
    sse.broadcast('callback_updated', item);
    return item;
  }

  // Edit the details on a card. Checks everything first, so a bad value changes nothing.
  // Returns an error message for the user, or null when saved to the item.
  function applyEdit(item, body) {
    const next = {};

    if ('name' in body) {
      next.name = String(body.name || '').trim().slice(0, 120);
      if (!next.name) return 'Enter a name';
    }

    if ('phones' in body) {
      const { phones, error } = parsePhones(body.phones, item.phones);
      if (error) return error;
      next.phones = phones;
      if (!next.phones.length && !item.email) return 'Enter a phone number';
    }

    if ('jobNumbers' in body) {
      // A job already on the card may since have been deleted, so keep what we had
      const { jobs, error } = parseJobs(body.jobNumbers, item.jobs);
      if (error) return error;
      next.jobs = jobs;
    }

    // messageAt says which message was on screen, in case a newer one has since arrived
    let msg = null;
    if ('text' in body) {
      msg = item.messages.find((m) => m.at === body.messageAt);
      if (!msg) return 'This callback has changed. Refresh and try again';
    }

    Object.assign(item, next);
    if (next.jobs?.length) item.known = true;
    if (msg) msg.text = String(body.text || '').replace(INVISIBLE_RE, '').trim().slice(0, 1500);
    item.updatedAt = new Date().toISOString();
    return null;
  }

  function openItems() {
    return data.items.filter((i) => !i.doneAt).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  // Plain text list for an SMS digest sent by Make.com
  function digest() {
    const open = openItems();
    if (!open.length) return { count: 0, text: '' };
    const now = Date.now();
    const lines = open.map((i) => {
      const hrs = Math.max(0, Math.round((now - new Date(i.createdAt)) / 36e5));
      const wait = hrs < 1 ? 'new' : hrs < 24 ? `${hrs}h` : `${Math.round(hrs / 24)}d`;
      const job = i.jobs[0] ? ` #${i.jobs[0].jobId}` : '';
      return `${i.name}${job} ${i.phones[0] || i.email || ''} (${wait})`.replace(/\s+/g, ' ').trim();
    });
    return { count: open.length, text: `Callbacks waiting (${open.length}):\n${lines.join('\n')}` };
  }

  function routes(app) {
    app.get('/api/callbacks', (_req, res) => res.json({ items: data.items }));

    app.get('/api/callbacks/digest', (_req, res) => res.json(digest()));

    app.post('/api/callbacks/intake', async (req, res) => {
      try {
        const body = req.body || {};
        if (!body.text && !body.message && !body.phone && !body.email && !body.from_email) {
          return res.status(400).json({ error: 'text, phone or email required' });
        }
        if (body.source === 'call' && body.phone) {
          const d = digits(body.phone);
          const ok = (d.length === 10 && d.startsWith('0')) || (d.length === 11 && d.startsWith('61'));
          if (!ok) return res.status(400).json({ error: `Check the number: ${body.phone} is not 10 digits` });
        }
        const out = await intake(body);
        res.json({ ok: true, id: out.item.id, merged: out.merged, duplicate: Boolean(out.duplicate), name: out.item.name, jobs: out.item.jobs.length });
      } catch (err) {
        console.error('Callback intake failed:', err.message);
        res.status(500).json({ error: 'Intake failed' });
      }
    });

    app.post('/api/callbacks/resolve', (req, res) => {
      const { key, outcome } = req.body || {};
      if (!key) return res.status(400).json({ error: 'key required' });
      const item = resolve(String(key), String(outcome || 'Resolved automatically').slice(0, 500));
      res.json({ ok: true, resolved: Boolean(item) });
    });

    // Suggestions while typing on the form. POST keeps names and numbers out of request logs.
    app.post('/api/callbacks/lookup', async (req, res) => {
      const { field, q } = req.body || {};
      try {
        res.json({ items: await people.search(String(field || ''), q) });
      } catch (err) {
        console.error('Callback lookup failed:', err.message);
        res.status(500).json({ error: 'Lookup failed' });
      }
    });

    // Manual add from the board
    app.post('/api/callbacks', async (req, res) => {
      const { name, phone, note, jobNumbers } = req.body || {};
      const { phones, error: phoneError } = parsePhones(req.body?.phones || (phone ? [phone] : []));
      if (phoneError) return res.status(400).json({ error: phoneError });
      const { jobs, error: jobError } = parseJobs(jobNumbers || []);
      if (jobError) return res.status(400).json({ error: jobError });
      if (!String(name || '').trim() && !phones.length && !jobs.length) {
        return res.status(400).json({ error: 'Enter a name, phone or job number' });
      }
      try {
        const out = await intake({ source: req.body.source === 'call' ? 'call' : 'manual', name, text: note || '' }, { phones, jobs });
        res.json(out.item);
      } catch (err) {
        console.error('Callback add failed:', err.message);
        res.status(500).json({ error: 'Add failed' });
      }
    });

    app.patch('/api/callbacks/:id', (req, res) => {
      const item = data.items.find((i) => i.id === req.params.id);
      if (!item) return res.status(404).json({ error: 'Not found' });
      if (['name', 'phones', 'jobNumbers', 'text'].some((k) => k in req.body)) {
        const error = applyEdit(item, req.body);
        if (error) return res.status(400).json({ error });
      }
      if ('done' in req.body) item.doneAt = req.body.done ? new Date().toISOString() : null;
      if ('outcome' in req.body) item.outcome = String(req.body.outcome || '').trim().slice(0, 500);
      save();
      sse.broadcast('callback_updated', item);
      res.json(item);
    });

    app.delete('/api/callbacks/:id', (req, res) => {
      const before = data.items.length;
      data.items = data.items.filter((i) => i.id !== req.params.id);
      if (data.items.length === before) return res.status(404).json({ error: 'Not found' });
      save();
      sse.broadcast('callback_removed', { id: req.params.id });
      res.json({ ok: true });
    });
  }

  return { routes, intake, digest };
}
