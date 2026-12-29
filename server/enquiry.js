// Lead emails arrive as a filled in form. Pull out who the client is and what they want,
// so a callback card leads with that instead of the form's own headings.

// ServiceM8 website enquiry. Forwarding flattens its table, so labels run into values:
// "Company Name   ROPE Contact Name   Jo Smith Emailjo@x.com\nPhone0400000000 Address..."
const WEBSITE_LABELS = ['Company Name', 'Contact Name', 'Email', 'Phone', 'Address'];
// Facebook lead alert from Make.com: each label on its own line, the value on the next
const FACEBOOK_LABELS = ['Job Number', 'Job Description', 'Contact Name', 'Postcode', 'Email', 'Mobile'];

const oneLine = (s) => String(s || '').replace(/\s+/g, ' ').trim();
// Keep paragraphs, but join lines the email program wrapped part way through a sentence
const unwrap = (s) => String(s || '').split(/\n\s*\n/).map(oneLine).filter(Boolean).join('\n\n');

function website(text) {
  const start = text.search(/^\s*Online enquiry from\b/im);
  if (start < 0) return null;
  // Tracking image ServiceM8 adds to the end of its emails
  const body = text.slice(start).replace(/\[https?:\/\/go\.servicem8\.com\/[^\]]*\]/gi, '');
  // Start at the form itself, so a client's name can never be mistaken for a label
  const first = body.search(/^\s*(?:Company Name|Contact Name)/m);
  if (first < 0) return null;
  const form = body.slice(first);
  // The client's own words come last and may contain any of the labels, so split them off first
  const d = form.indexOf('Description');
  if (d < 0) return null;
  const head = form.slice(0, d);
  const found = [];
  let from = 0;
  for (const label of WEBSITE_LABELS) {
    const at = head.indexOf(label, from);
    if (at < 0) continue;
    from = at + label.length;
    found.push({ label, at, valueAt: from });
  }
  const f = {};
  found.forEach((x, i) => { f[x.label] = oneLine(head.slice(x.valueAt, found[i + 1]?.at)); });
  return {
    start,
    name: f['Contact Name'] || '',
    want: unwrap(form.slice(d + 'Description'.length)),
    where: f.Address || '',
  };
}

function facebook(text) {
  const start = text.search(/^.*New Lead Received\s*$/im);
  if (start < 0) return null;
  const f = {};
  let label = '';
  for (const line of text.slice(start).split('\n')) {
    const l = line.trim();
    if (/Action Required|^This is an automated notification/i.test(l)) break;
    if (FACEBOOK_LABELS.includes(l)) label = l;
    else if (label && l) f[label] = f[label] ? `${f[label]}\n${l}` : l;
  }
  if (!f['Contact Name'] && !f['Job Description']) return null;
  // Form answers come through as security_doors
  const want = (f['Job Description'] || '').replace(/_/g, ' ').trim();
  return {
    start,
    name: oneLine(f['Contact Name']),
    want: want ? `Enquiry: ${want}` : '',
    where: f.Postcode ? `Postcode ${oneLine(f.Postcode)}` : '',
  };
}

// Returns { name, want, where, before } or null when the message is not a lead form.
// before is anything above the form, such as David's own note.
export function parseEnquiry(text = '') {
  const t = String(text);
  const e = website(t) || facebook(t);
  if (!e) return null;
  const before = t.slice(0, e.start).replace(/^\s*Online Enquiry\s*$/gim, '').trim();
  return { name: e.name.slice(0, 120), want: e.want, where: e.where, before };
}

// Card text: what they want first. The address is left out when the job on the card shows it.
export function enquiryText(e, hasJob) {
  return [e.before, e.want, hasJob ? '' : e.where].filter(Boolean).join('\n\n');
}
