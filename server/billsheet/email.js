// Bill Sheet email: an HTML table laid out like the Xero bill, so accounts can copy straight across.
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const fmt = (n) => n.toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function billSheetSubject(jobNumber, { test = false } = {}) {
  return `${test ? 'TEST ' : ''}Bill Sheet Job #${jobNumber} Canbrax`;
}

export function billSheetHtml(jobNumber, sheet, { test = false, orderFile = '' } = {}) {
  const td = 'style="border:1px solid #d0d5dd;padding:6px 8px;vertical-align:top"';
  const tdr = 'style="border:1px solid #d0d5dd;padding:6px 8px;text-align:right;white-space:nowrap"';
  const th = 'style="border:1px solid #1f3a5f;padding:6px 8px;background:#1f3a5f;color:#fff;text-align:left"';

  const rows = sheet.lines.map((l) => {
    const flag = l.checks.length ? `<br><span style="color:#b42318;font-size:12px">&#9888; ${esc(l.checks.join('; '))}</span>` : '';
    const unit = l.unit === null ? '<strong style="color:#b42318">price needed</strong>' : fmt(l.unit);
    const amt = l.unit === null ? '' : fmt(l.unit * l.qty);
    return `<tr><td ${td}>${esc(l.desc)}${flag}</td><td ${tdr}>${fmt(l.qty)}</td><td ${tdr}>${unit}</td><td ${tdr}>${amt}</td></tr>`;
  }).join('');

  const formGap = sheet.source === 'final' && sheet.formTotal && Math.abs(sheet.formTotal - sheet.subtotal) > 0.5
    ? ` <strong>Note:</strong> the order form shows $${fmt(sheet.formTotal)} ex GST, which differs from these lines by $${fmt(Math.abs(sheet.formTotal - sheet.subtotal))}.`
    : '';
  const check = (sheet.missing
    ? `<strong>${sheet.missing} line${sheet.missing > 1 ? 's' : ''} still need a price.</strong> The totals below leave ${sheet.missing > 1 ? 'them' : 'it'} out, so use Canbrax's invoice total for those lines and flag it to David.`
    : `Canbrax's invoice total should be <strong>$${fmt(sheet.total)}</strong> incl. GST. If it differs, don't enter it. Flag it to David so the price can be queried.`) + formGap;

  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#1d2939;max-width:760px">
${test ? '<p style="background:#fef0c7;padding:8px 10px;border-radius:6px"><strong>TEST ONLY.</strong> This is how the Bill Sheet email to accounts will look.</p>' : ''}
<p>Hi,</p>
<p>The order form for job #${esc(jobNumber)} has been sent to Canbrax. When their invoice arrives, use the details below to enter the bill in Xero.</p>
<table style="border-collapse:collapse;margin:12px 0">
<tr><td ${td}><strong>Contact</strong></td><td ${td}>Canbrax Wholesale Screens</td></tr>
<tr><td ${td}><strong>Reference</strong></td><td ${td}>INV ______ / JOB ${esc(jobNumber)} (add the Canbrax invoice number)</td></tr>
<tr><td ${td}><strong>Amounts are</strong></td><td ${td}>Tax Exclusive</td></tr>
<tr><td ${td}><strong>Account</strong></td><td ${td}>Cost of Goods Sold</td></tr>
<tr><td ${td}><strong>Tax rate</strong></td><td ${td}>GST on Expenses</td></tr>
</table>
<table style="border-collapse:collapse;width:100%">
<tr><th ${th}>Description</th><th ${th}>Qty</th><th ${th}>Unit Price</th><th ${th}>Amount AUD</th></tr>
<tr><td ${td}>${esc(sheet.heading)}</td><td ${td}></td><td ${td}></td><td ${td}></td></tr>
${rows}
<tr><td colspan="3" ${tdr}><strong>Subtotal</strong></td><td ${tdr}><strong>${fmt(sheet.subtotal)}</strong></td></tr>
<tr><td colspan="3" ${tdr}><strong>GST 10%</strong></td><td ${tdr}><strong>${fmt(sheet.gst)}</strong></td></tr>
<tr><td colspan="3" ${tdr}><strong>Total incl. GST</strong></td><td ${tdr}><strong>${fmt(sheet.total)}</strong></td></tr>
</table>
<p style="background:#f2f4f7;border:1px solid #1f3a5f;padding:10px;border-radius:6px;margin-top:14px"><strong>Check before approving:</strong> ${check}</p>
<p style="color:#667085;font-size:12px">${sheet.source === 'final'
  ? `Rooms, sizes and Canbrax prices taken from the final order form ${esc(orderFile)} in OneDrive (Serene Security/Orders).`
  : `The final order form was not found in OneDrive, so this was priced from the Canbrax price book (3 Aug 2026) using ${esc(orderFile || 'the ServiceM8 order form')}. Check it against the order form that was sent.`} Sent by Serene Board.</p>
</div>`;
}

export async function sendEmail({ apiKey, from, to, subject, html }) {
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from, to: [].concat(to), subject, html }),
  });
  if (!res.ok) throw new Error(`Resend ${res.status}: ${await res.text().catch(() => '')}`);
  return res.json();
}
