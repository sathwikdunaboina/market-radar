// PIN login for a server other people can reach (APP_PIN). Without a PIN every request is let through, as before.
// A login sets a signed cookie (no server-side sessions, so it survives restarts); changing APP_PIN or
// SESSION_SECRET signs everyone out. Wrong PINs are limited per address and in total, so a short PIN cannot be
// guessed quickly: after `perIp` misses an address waits `ipLockMs`, and after `globalMax` misses from anywhere within
// `globalWindowMs` no new login is accepted until that window ends (browsers already logged in keep working).
import crypto from 'node:crypto';

export const COOKIE = 'mr_session';

export function makeAuth({ pin = '', secret = '', days = 30, perIp = 5, ipLockMs = 15 * 60000, globalMax = 20, globalWindowMs = 60 * 60000, now = () => Date.now() } = {}) {
  const on = String(pin).length > 0;
  const key = crypto.createHmac('sha256', `${secret}|market-radar-session`).update(String(pin)).digest();
  const sign = (exp) => crypto.createHmac('sha256', key).update(String(exp)).digest('base64url');
  const digest = (s) => crypto.createHash('sha256').update(String(s)).digest();
  const fails = new Map(); // address -> {n, until}
  let total = { start: 0, n: 0 };

  // The cookie value for a new login: expiry time and its signature.
  const token = () => { const exp = now() + days * 86400000; return `${exp}.${sign(exp)}`; };
  function valid(cookieHeader) {
    if (!on) return true;
    const m = /(?:^|;\s*)mr_session=([^;]+)/.exec(cookieHeader || '');
    if (!m) return false;
    const [exp, sig] = m[1].split('.');
    if (!(+exp > now()) || !sig) return false;
    const want = Buffer.from(sign(exp)), got = Buffer.from(sig);
    return want.length === got.length && crypto.timingSafeEqual(want, got);
  }
  // How long before this address may try again (0: now).
  function wait(ip) {
    const t = now(), f = fails.get(ip);
    if (t - total.start > globalWindowMs) total = { start: t, n: 0 };
    const ipWait = f && f.until > t ? f.until - t : 0;
    const allWait = total.n >= globalMax ? total.start + globalWindowMs - t : 0;
    return Math.max(ipWait, allWait);
  }
  // One login attempt: {ok: true, token} or {ok: false, wait (ms before another try is accepted), left (tries before
  // this address waits)}.
  function attempt(ip, given) {
    const w = wait(ip);
    if (w > 0) return { ok: false, wait: w, left: 0 };
    if (crypto.timingSafeEqual(digest(given), digest(pin))) { fails.delete(ip); return { ok: true, token: token() }; }
    const t = now(), f = fails.get(ip) || { n: 0, until: 0 };
    f.n += 1; total.n += 1;
    if (f.n >= perIp) { f.until = t + ipLockMs; f.n = 0; }
    fails.set(ip, f);
    if (fails.size > 10000) for (const [k, v] of fails) if (v.until < t) fails.delete(k);
    return { ok: false, wait: wait(ip), left: f.until > t ? 0 : perIp - f.n };
  }
  return { on, valid, attempt, wait, token, maxAge: days * 86400 };
}

// Where to go after logging in: a path on this server only.
export function safeNext(next) {
  const s = String(next || '');
  return /^\/(?![/\\])[!-[\]-~]*$/.test(s) && s.length < 300 ? s : '/'; // printable ASCII, no backslash, not //host
}

// The login page: its own styles, nothing loaded from elsewhere. The page's #hash (a screen) is carried through.
export function loginPage({ error = '', next = '/' } = {}) {
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>Market Radar: enter PIN</title>
<style>
:root{color-scheme:dark;--bg:#0e1116;--panel:#151a21;--line:#262f3b;--ink:#e8edf3;--muted:#95a1b1;--accent:#4c8dff;--down:#ff7b7f}
@media (prefers-color-scheme:light){:root{color-scheme:light;--bg:#f3f5f8;--panel:#fff;--line:#dce2ea;--ink:#131a24;--muted:#596474;--accent:#2a6fdb;--down:#c4313a}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;padding:20px}
form{width:min(100%,340px);background:var(--panel);border:1px solid var(--line);border-radius:16px;padding:26px 24px;display:flex;flex-direction:column;gap:14px}
h1{margin:0;font-size:22px;display:flex;align-items:center;gap:10px}p{margin:0;color:var(--muted);font-size:14px}
label{font-size:14px;color:var(--muted);display:flex;flex-direction:column;gap:6px}
input{font:inherit;font-size:24px;letter-spacing:.35em;text-align:center;color:var(--ink);background:var(--bg);border:1px solid var(--line);border-radius:10px;padding:10px;width:100%}
input:focus{outline:2px solid var(--accent);outline-offset:1px}
button{font:inherit;font-weight:600;color:#fff;background:var(--accent);border:0;border-radius:10px;padding:12px;cursor:pointer;min-height:46px}
.err{color:var(--down);font-size:14px}
</style></head><body>
<form method="post" action="/login" autocomplete="on">
<h1><svg width="26" height="26" viewBox="0 0 26 26" aria-hidden="true"><circle cx="13" cy="13" r="11" fill="none" stroke="currentColor" stroke-width="2" opacity=".8"/><path d="M13 13 L21 6" stroke="#22a861" stroke-width="2.5" stroke-linecap="round"/><circle cx="13" cy="13" r="2" fill="currentColor"/></svg>Market Radar</h1>
<p>Enter your PIN to open the app.</p>
${error ? `<p class="err" role="alert">${esc(error)}</p>` : ''}
<label>PIN<input name="pin" type="password" inputmode="numeric" autocomplete="current-password" required autofocus maxlength="64"></label>
<input type="hidden" name="next" value="${esc(next)}">
<button type="submit">Open</button>
</form>
<script>var n=document.querySelector('[name=next]');if(n.value==='/'&&(location.pathname!=='/login'||location.hash))n.value=(location.pathname==='/login'?'/':location.pathname)+location.hash;</script>
</body></html>`;
}
