// Phone number helpers shared by callbacks and the client directory.

export function digits(s) {
  return String(s || '').replace(/\D/g, '');
}

// Last 9 digits identify an Australian number regardless of 0 / +61 prefix.
// 8 digit numbers are Brisbane landlines saved without the 07 area code.
export function phoneKey(s) {
  const d = digits(s);
  if (d.length === 8) return '7' + d;
  return d.length >= 9 ? d.slice(-9) : '';
}

export function formatPhone(s) {
  const k = phoneKey(s);
  if (!k) return String(s || '').trim();
  const local = '0' + k;
  return local.startsWith('04')
    ? `${local.slice(0, 4)} ${local.slice(4, 7)} ${local.slice(7)}`
    : `${local.slice(0, 2)} ${local.slice(2, 6)} ${local.slice(6)}`;
}

// Tidy a complete phone number for display, or '' if it is not one.
// formatPhone only knows standard Australian numbers, so 13/1300/1800 and overseas stay as typed.
export function cleanPhone(raw) {
  const p = String(raw || '').trim();
  if (!p || !/^[+\d\s().-]+$/.test(p)) return '';
  const d = digits(p);
  if (/^1[38]00\d{6}$/.test(d) || /^13\d{4}$/.test(d)) return p;
  if (p.startsWith('+') && !d.startsWith('61')) return d.length >= 8 && d.length <= 15 ? p : '';
  if (d.length === 9 && d.startsWith('4')) return formatPhone(p); // mobile saved without its leading 0
  const ok = d.length === 8 || (d.length === 10 && d.startsWith('0')) || (d.length === 11 && d.startsWith('61'))
    || (d.length === 12 && d.startsWith('610'));
  return ok ? formatPhone(p) : '';
}
