import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { createCallbacks } from './callbacks.js';

const JOB = { uuid: 'j1', generated_job_id: '2361', company_uuid: 'c1', company_name: 'ACME', job_address: '1 Test Street, Clontarf QLD', status: 'Quote' };
const CONTACT = { company_uuid: 'c1', company: 'ACME', name: '', email: 'jo@example.com', phones: [], keys: [] };
const HEAD = `\n\n---------- Forwarded message ---------\nDate: 30th December 2026 at 5:54 AM\nSubject: Online Enquiry\nTo: x@inbox.servicem8.com\nFrom: jo@example.com\n\n\n`;
const WANT = 'I am after security screens for a bathroom window and bedroom window';
const FLAT = `${HEAD}ONLINE ENQUIRY\n\nOnline enquiry from Jo Smith.\n\n\n\nCompany Name   ACME Contact Name   Jo Smith Emailjo@example.com\nPhone0400000001 Address1 Test Street, Clontarf QLD, Australia DescriptionI\nam after security screens for a bathroom window and bedroom window\n\n[https://go.servicem8.com/rr---?/abc/spacer.gif]`;
const ROWS = `${HEAD}Online Enquiry\nOnline enquiry from Jo Smith.\n\nCompany Name   \tACME\nContact Name   \tJo Smith\nEmail\tjo@example.com\nPhone\t0400000001\nAddress\t1 Test Street, Clontarf QLD, Australia\nDescription\t${WANT}\n`;
const FB = `\n\nDavid Diggins\nOwner, Serene Security Pty Ltd\n\n\nFrom: Serene Security <info@serenesecurity.com.au>\nSent: Friday, 25 December 2026 3:00 PM\nTo: Serene Security <info@serenesecurity.com.au>\nSubject: FB Lead - 2361\n\n🔔 New Lead Received\nJob Number\n2361\nJob Description\nsecurity_doors\nContact Name\nJo Smith\nPostcode\n4020\nEmail\njo@example.com<mailto:jo@example.com>\nMobile\n+61400000001\n\n⚡ Action Required — Follow up with this lead as soon as possible\n\n\nThis is an automated notification from Serene Security's lead management system.\n`;

function setup({ jobs = [JOB], contacts = [CONTACT], items } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'cb-'));
  if (items) writeFileSync(join(dataDir, 'callbacks.json'), JSON.stringify({ items }));
  const cb = createCallbacks({
    dataDir, sm8: { addJobNote: async () => {} }, cache: { getJobs: () => jobs }, sse: { broadcast() {} },
    people: { list: async () => contacts, findJob: () => null },
  });
  return { cb, saved: () => JSON.parse(readFileSync(join(dataDir, 'callbacks.json'), 'utf-8')).items };
}
const mail = (text, extra = {}) => ({ source: 'email', from_email: 'info@serenesecurity.com.au', from_name: 'Serene Security', subject: 'FW: Online Enquiry', text, ...extra });

for (const [label, text] of [['flattened', FLAT], ['one row per line', ROWS]]) {
  test(`website enquiry, ${label}`, async () => {
    const { item } = await setup().cb.intake(mail(text));
    assert.equal(item.name, 'Jo Smith');
    assert.equal(item.company, 'ACME');
    assert.equal(item.email, 'jo@example.com');
    assert.deepEqual(item.phones, ['0400 000 001']);
    assert.equal(item.jobs[0].jobId, '2361');
    assert.equal(item.messages[0].text, WANT);
  });
}

test('address is kept when no job matched', async () => {
  const { item } = await setup({ jobs: [], contacts: [] }).cb.intake(mail(ROWS));
  assert.equal(item.messages[0].text, `${WANT}\n\n1 Test Street, Clontarf QLD, Australia`);
});

test('labels inside the description, empty company and own note survive', async () => {
  const text = `Call after 3pm\n${ROWS.replace('\tACME', '\t').replace(WANT, 'Email me first. Phone is off.\n\nAddress is a unit')}`;
  const { item } = await setup().cb.intake(mail(text));
  assert.equal(item.name, 'Jo Smith');
  assert.equal(item.messages[0].text, '[Your note] Call after 3pm\n\nEmail me first. Phone is off.\n\nAddress is a unit');
});

test('Facebook lead alert', async () => {
  const { item } = await setup({ contacts: [] }).cb.intake(mail(FB, { subject: 'FW: FB Lead - 2361' }));
  assert.equal(item.name, 'Jo Smith');
  assert.deepEqual(item.phones, ['0400 000 001']);
  assert.equal(item.jobs[0].jobId, '2361');
  assert.equal(item.messages[0].text, 'Enquiry: security doors');
});

test('ordinary client email with no sender name never shows our name', async () => {
  const text = `${HEAD}Hi, can you call me about my doors?`;
  const known = await setup({ contacts: [{ ...CONTACT, name: 'Jo Smith' }] }).cb.intake(mail(text));
  assert.equal(known.item.name, 'Jo Smith');
  assert.equal(known.item.messages[0].text, 'Hi, can you call me about my doors?');
  const unknown = await setup({ jobs: [], contacts: [] }).cb.intake(mail(text));
  assert.equal(unknown.item.name, 'jo@example.com');
});

test('ordinary client email with a sender name is unchanged', async () => {
  const { item } = await setup().cb.intake(mail(`${HEAD.replace('From: jo', 'From: Jo Smith <jo').replace('.com\n\n\n', '.com>\n\n\n')}Hello`));
  assert.equal(item.name, 'Jo Smith');
});

test('open cards already on the board are tidied once', () => {
  const text = FLAT.slice(FLAT.indexOf('ONLINE'));
  const card = { id: '1', name: 'Serene Security', jobs: [{ jobId: '2361' }], phones: [], doneAt: null, messages: [{ at: 'a', source: 'email', text }] };
  const { saved } = setup({ items: [card, { ...card, id: '2', doneAt: 'x' }] });
  const [open, done] = saved();
  assert.equal(open.name, 'Jo Smith');
  assert.equal(open.messages[0].text, WANT);
  assert.equal(done.name, 'Serene Security');
});
