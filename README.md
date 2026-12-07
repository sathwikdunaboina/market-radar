# Market Radar

A self-hosted market scanner for Indian stocks and crypto, in the spirit of the sector-heatmap tools traders use. It shows:

| Screen | What you get |
|---|---|
| **Sectors** | Heatmap of ~170 NSE stocks grouped into 15 sectors (tile size = turnover or size of move, colour = % change), sector strength ranking, most active stocks, and a sortable, searchable table per sector with LTP, % change, relative volume (RVol) and a signal arrow. Tap any stock for its daily chart. |
| **Index sentiment** | Intraday candles for Nifty 50, Bank Nifty, Fin Nifty or Sensex (1m / 3m / 5m / 15m) with VWAP and EMA 21, a buy/sell sentiment dial built from 8 indicators, and an open-interest-by-strike chart with PCR, max pain, support and resistance from the NSE option chain. |
| **Swing scanner** | 10-day breakouts, 50-day breakouts and a reversal radar from daily candles, as cards with sparklines and % move since the signal. |
| **Crypto signals** | BTC, ETH, SOL, BNB, XRP, DOGE on 5m to 1d with a trend-ribbon indicator (EMA + ATR trailing stop), buy/sell markers, the current trade, recent signals with hypothetical results, win rate, and a signal board for all coins. |
| **Alert bot** | New breakouts, reversals and crypto trend flips appear in the alerts panel, as browser notifications, and optionally in Telegram. |

No dependencies: just Node.js 18 or newer.

## Run it

```bash
cd market-radar
node server.js
```

Open <http://localhost:8080>. The first load fetches every symbol from Yahoo Finance and takes 10 to 30 seconds; until then the page shows simulated data with a yellow banner.

### Open it on your phone

Run the server on a computer on the same Wi-Fi, listening on all interfaces:

```bash
HOST=0.0.0.0 node server.js          # macOS / Linux
set HOST=0.0.0.0 && node server.js   # Windows cmd
```

Then open `http://<your-computer's-IP>:8080` on the phone. Only do this on a network you trust.

### Telegram alerts

1. In Telegram, message **@BotFather**, send `/newbot`, and copy the token.
2. Send any message to your new bot, then open `https://api.telegram.org/bot<TOKEN>/getUpdates` and copy `chat.id`.
3. Start the server with both values:

```bash
TELEGRAM_BOT_TOKEN=123:abc TELEGRAM_CHAT_ID=987654 node server.js
```

The bot stays quiet on its first scan after a restart, then sends each new setup once.

### Settings (environment variables)

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | 8080 | Web port |
| `HOST` | 127.0.0.1 | Use `0.0.0.0` to reach it from other devices |
| `REFRESH_SECONDS` | 60 | Stock refresh while NSE is open (15 min when closed) |
| `CONCURRENCY` | 8 | Parallel requests to Yahoo |
| `ALERT_CRYPTO` | all coins | Comma list for the bot, e.g. `BTCUSDT,ETHUSDT` |
| `ALERT_TF` | 15m | Bot timeframe: 5m, 15m, 1h, 4h, 1d |
| `ALERT_LEN` / `ALERT_MULT` | 21 / 1.5 | Trend-ribbon EMA length and ATR multiple for the bot |
| `TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHAT_ID` | unset | Turn on Telegram alerts |

### Change the stock list

Edit `public/universe.json`. Sectors are plain lists of NSE symbols (the server adds `.NS` for Yahoo). If a symbol is renamed or delisted, the page lists it in a banner so you can fix it. Index constituents change a few times a year, so check the lists against NSE now and then.

## How the numbers are calculated

- **% change**: last price vs the previous session's close.
- **RVol**: today's volume / 20-day average volume, pro-rated for how much of the 09:15 to 15:30 session has passed.
- **Signal arrow**: up when green and in the top 40% of the day's range; down when red and in the bottom 40%.
- **Sector strength**: equal-weight average % change of the sector's stocks.
- **10 / 50-day breakout**: first daily close above the prior 10 / 50-session high (or below the low), within the last 5 sessions.
- **Reversal**: RSI(14) under 32 in the previous 3 sessions, then a green candle closing above the prior high (mirror image above 68 for bearish).
- **Sentiment dial**: average of votes from price vs VWAP, EMA 9 vs 21, RSI 14, MACD histogram, trend ribbon, move since open, member breadth, and put-call ratio. +60 and above is strong buy, +20 buy, −20 to +20 neutral.
- **Trend ribbon**: EMA of close with an ATR(10) trailing stop that only moves with the trend. A close through the stop flips the trend. Results assume holding until the next signal, with no fees or slippage. Alerts fire only on closed candles.

All of this lives in `public/js/analytics.js`, shared by the browser and the bot.

## Data sources and limits

- **NSE stocks and indices**: Yahoo Finance chart API. Free, but delayed (typically up to 15 minutes for NSE) and unofficial. For real-time ticks, swap `lib/providers.js` to your broker's market-data API (Upstox, Zerodha Kite, Angel One SmartAPI and others offer one).
- **Crypto**: Binance public market data (falls back to Yahoo).
- **Option chain**: nseindia.com. NSE frequently blocks automated requests; when it does, the OI panel says so and retries.
- Exchange holidays are not modelled.
- Without the server (for example, the hosted preview) the page runs on simulated data and labels it as such everywhere.

## Project layout

```
server.js            HTTP server, caching, refresh loop, bot scheduling
lib/providers.js     Yahoo, Binance and NSE fetchers
lib/bot.js           Alert detection and Telegram sender
public/index.html    The app
public/js/app.js     Screens and interaction
public/js/analytics.js  Indicators, scans, sentiment, treemap layout
public/js/charts.js  Canvas candlestick chart, gauge, sparklines
public/js/data.js    Live API client with simulated fallback
public/js/demo.js    Simulated market for offline use
public/universe.json Sectors, indices and coins
test/                node --test suites (npm test)
```

## Not included

This is a scanner and alert bot. It does not place orders. Adding execution means connecting a broker API with your own credentials and risk controls; do that only after paper-trading the signals.

Signals are mechanical filters for research, not investment advice.
