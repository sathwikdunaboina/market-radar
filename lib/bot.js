// Alert bot: watches for new swing setups and crypto trend flips, logs them,
// serves them to the web app and (optionally) sends them to Telegram.
import * as A from '../public/js/analytics.js';

const alerts = [];
const seen = new Set();
let primedSwing = false;
const primedCx = new Set();
const NAMES = { bo10: '10-day', bo50: '50-day', rev: 'reversal' };

export const alertsSince = (t = 0) => alerts.filter((a) => a.t > t);

function push(a) {
  alerts.push(a);
  if (alerts.length > 300) alerts.shift();
  console.log(`[alert] ${new Date(a.t).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata' })} ${a.text}`);
  sendTelegram(a.text);
}

async function sendTelegram(text) {
  const token = process.env.TELEGRAM_BOT_TOKEN, chat = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chat) return;
  try {
    const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chat, text: `Market Radar: ${text}` }),
    });
    if (!r.ok) console.warn(`[telegram] HTTP ${r.status}`);
  } catch (e) { console.warn(`[telegram] ${e.message}`); }
}

// Called after every market refresh. The first pass only records what already exists, so a restart doesn't flood you.
export function onMarket(stocks, primary) {
  const sw = A.swingScan(stocks, primary);
  for (const k of ['bo10', 'bo50', 'rev']) {
    for (const x of sw[k]) {
      if (x.barsAgo !== 0) continue;
      const key = `${k}:${x.sym}:${x.t}:${x.dir}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (!primedSwing) continue;
      const what = k === 'rev' ? (x.dir > 0 ? 'bullish reversal' : 'bearish reversal') : `${NAMES[k]} ${x.dir > 0 ? 'breakout' : 'breakdown'}`;
      push({ key, t: Date.now(), dir: x.dir, text: `${x.sym} ${what} at ₹${A.fmt(x.price)}` });
    }
  }
  primedSwing = true;
}

// Trend-ribbon flips on closed candles only (the forming candle can still flip back).
export async function scanCrypto(getKlines, coins, tf, opts) {
  for (const coin of coins) {
    try {
      const candles = await getKlines(coin.id, tf, 300);
      const n = candles.length;
      const closed = A.trendRibbon(candles, opts).signals.filter((s) => s.idx < n - 1).at(-1);
      if (closed) {
        const key = `cx:${coin.id}:${tf}:${closed.t}:${closed.dir}`;
        if (!seen.has(key)) {
          seen.add(key);
          if (primedCx.has(coin.id) && closed.idx >= n - 3) {
            push({ key, t: Date.now(), dir: closed.dir, text: `${coin.short} ${closed.dir > 0 ? 'buy' : 'sell'} signal on ${tf} at $${closed.price.toLocaleString('en-US', { maximumFractionDigits: closed.price >= 1 ? 2 : 5 })}` });
          }
        }
      }
      primedCx.add(coin.id);
    } catch (e) { console.warn(`[crypto] ${coin.id}: ${e.message}`); }
  }
}
