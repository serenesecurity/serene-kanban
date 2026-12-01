// Login for Serene Board.
// One shared password (BOARD_PASSWORD) protects every page and API route.
// Machines (Make.com) use the REPORT_API_KEY in an x-api-key header instead.
// Secrets live in Railway variables only, never in this repo.
import { createHmac, timingSafeEqual } from 'crypto';

const COOKIE = 'sb_session';
const DAYS = 30;

// Routes other systems call without a login. Keep this list short.
const OPEN = [
  { method: 'POST', path: '/api/webhook' },        // ServiceM8 webhook (only triggers a refetch from ServiceM8)
  { method: 'POST', path: '/api/orders/batch' },   // Measure Matrix cutting form sends items here
];
const OPEN_FILES = new Set(['/favicon.png', '/logo.png', '/login', '/logout']);

function safeEqual(a, b) {
  const x = Buffer.from(String(a)); const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function createAuth({ password, secret, apiKey }) {
  const key = secret || (password ? createHmac('sha256', 'serene-board').update(password).digest('hex') : '');
  const sign = (exp) => createHmac('sha256', key).update(String(exp)).digest('hex');
  const attempts = new Map(); // ip -> { n, until }

  function validSession(req) {
    const raw = parseCookies(req.headers.cookie)[COOKIE];
    if (!raw || !key) return false;
    const [exp, sig] = raw.split('.');
    return Number(exp) > Date.now() && sig && safeEqual(sig, sign(exp));
  }

  function validKey(req) {
    const k = req.headers['x-api-key'];
    return Boolean(apiKey && k && safeEqual(k, apiKey));
  }

  function loginPage(message = '') {
    return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Serene Board · Sign in</title><link rel="icon" type="image/png" href="/favicon.png">
<style>
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0f1729;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#e5e9f0}
form{background:#17213a;border:1px solid #2a3654;border-radius:12px;padding:32px;width:min(340px,90vw);display:flex;flex-direction:column;gap:14px}
img{height:40px;align-self:center}h1{font-size:18px;font-weight:600;margin:0;text-align:center}
input{padding:10px 12px;border-radius:8px;border:1px solid #2a3654;background:#0f1729;color:#e5e9f0;font-size:15px}
button{padding:10px;border:0;border-radius:8px;background:#2aa7e0;color:#fff;font-size:15px;font-weight:600;cursor:pointer}
p{margin:0;font-size:13px;color:#f28b82;text-align:center}
</style></head><body>
<form method="POST" action="/login"><img src="/logo.png" alt="Serene Security"><h1>Serene Board</h1>
<input type="password" name="password" placeholder="Password" autocomplete="current-password" autofocus required>
<input type="hidden" name="next" value="">
<button type="submit">Sign in</button>${message ? `<p>${message}</p>` : ''}</form>
<script>document.querySelector('[name=next]').value=new URLSearchParams(location.search).get('next')||'/';</script>
</body></html>`;
  }

  function middleware(req, res, next) {
    if (OPEN_FILES.has(req.path)) return next();
    if (OPEN.some((o) => o.method === req.method && o.path === req.path)) return next();
    if (validKey(req) || validSession(req)) return next();
    if (req.path.startsWith('/api/')) return res.status(401).json({ error: 'Sign in required' });
    return res.redirect(`/login?next=${encodeURIComponent(req.originalUrl)}`);
  }

  function routes(app) {
    app.get('/login', (_req, res) => {
      if (!password) return res.status(503).send(loginPage('Login is not set up yet. Add BOARD_PASSWORD in Railway variables.'));
      res.send(loginPage());
    });
    app.post('/login', (req, res) => {
      const ip = req.ip || 'x';
      const a = attempts.get(ip) || { n: 0, until: 0 };
      if (a.until > Date.now()) return res.status(429).send(loginPage('Too many tries. Wait 15 minutes.'));
      if (!password) return res.status(503).send(loginPage('Login is not set up yet. Add BOARD_PASSWORD in Railway variables.'));
      if (!safeEqual(req.body?.password || '', password)) {
        a.n += 1; if (a.n >= 10) { a.n = 0; a.until = Date.now() + 15 * 60 * 1000; }
        attempts.set(ip, a);
        return res.status(401).send(loginPage('Wrong password.'));
      }
      attempts.delete(ip);
      const exp = Date.now() + DAYS * 864e5;
      res.setHeader('Set-Cookie', `${COOKIE}=${exp}.${sign(exp)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${DAYS * 86400}`);
      const nextUrl = String(req.body?.next || '/');
      res.redirect(nextUrl.startsWith('/') && !nextUrl.startsWith('//') ? nextUrl : '/');
    });
    app.get('/logout', (_req, res) => {
      res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`);
      res.redirect('/login');
    });
  }

  return { middleware, routes };
}
