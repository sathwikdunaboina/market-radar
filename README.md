# Market Radar

A self-hosted scanner for the Indian stock market (NSE, plus the Sensex), in the spirit of the sector-heatmap tools traders use. It shows:

| Screen | What you get |
|---|---|
| **Sectors** | Heatmap of ~240 NSE stocks, including every F&O stock, grouped into 22 sectors (tile size = turnover or size of move, colour = % change). Switch the heatmap to **F&O only** to see just the F&O stocks, each once in its sector. Also a sector strength ranking, most active stocks, and a sortable, searchable table per sector with LTP, % change, relative volume (RVol) and a signal arrow; the **F&O** table lists all F&O stocks and comes first. Tap any stock for its daily chart. |
| **Top picks** | The best four index options to buy right now (at most two per index), recalculated every minute. Direction comes from each index's 5-minute sentiment score (calls at +20 or more, puts at −20 or less; nothing when it sits in between). Strikes from two in the money to three out of the money are scored out of 100 for trend strength, the OI shift near the money, the option's own build-up (price and OI), liquidity, delta, room to the next OI wall and IV. Each pick shows the last price, a stop loss and a target (set on the index from the trend ribbon or ATR, carried to the premium by delta), reward to risk, the cost of one lot (with Upstox) and the reasons. On an expiry day it uses the next expiry. An index table explains why any index has no pick. A rule-based screen, not advice. |
| **Index sentiment** | Intraday candles for Nifty 50, Bank Nifty, Fin Nifty or Sensex (1m / 3m / 5m / 15m) with VWAP and EMA 21, a buy/sell sentiment dial built from 8 indicators, and an open-interest-by-strike chart with PCR, max pain, support and resistance from the option chain (Upstox, or NSE without it). |
| **Swing scanner** | 10-day breakouts, 50-day breakouts and a reversal radar from daily candles, as cards with sparklines and % move since the signal. Filter to **F&O only** for stocks you can trade in futures and options. |
| **Option chain** | Full chain for Nifty, Bank Nifty, Fin Nifty, Sensex and every F&O stock: calls and puts side by side with OI (and bars), change in OI, volume, IV, LTP and its change, in-the-money shading, the spot price line, and totals. Pick any expiry; show ±10, ±20 or all strikes. Above the table: put-call ratio, max pain, ATM IV, and support and resistance from the highest put and call OI, plus the lot size from Upstox. Open it from the tab, from a stock's popup (**Option chain** button) or from the OI panel on Index sentiment. |
| **Backtest** | `node backtest.js` replays the Top picks rules on the last month of 5-minute index candles and reports the win rate (see below). |
| **Alert bot** | New 10-day and 50-day breakouts and reversals appear in the alerts panel, as browser notifications, and optionally in Telegram. |

No dependencies: just Node.js 18 or newer (22 or newer for Upstox tick streaming).

Prices come from Yahoo Finance (free, delayed) until you [connect Upstox](#real-time-data-from-upstox), which switches the whole app to real-time data.

## Run it

```bash
cd market-radar
node server.js
```

Open <http://localhost:8080>. The first load fetches every symbol from Yahoo Finance and takes 10 to 30 seconds; until then the page shows simulated data with a yellow banner.

The page refreshes everything on screen every minute by itself. The bar under the tabs counts down to the next refresh, and its **Refresh** button reloads straight away. With Upstox connected, prices also stream in between refreshes.

### Real-time data from Upstox

With an Upstox account, Market Radar streams live ticks over Upstox's market-data WebSocket and uses Upstox for daily and intraday candles and the option chain (Sensex options included). The page shows **Upstox, streaming** in the top-right corner when this is working.

1. Sign in at the [Upstox developer apps page](https://account.upstox.com/developer/apps) and create an app. Set its **Redirect URL** to exactly `http://localhost:8080/upstox/callback`.
2. Copy `.env.example` to `.env` and fill in the app's **API key** and **API secret**:

   ```bash
   cp .env.example .env      # then edit .env
   node --env-file=.env server.js
   ```

   (`--env-file` needs Node 20.6 or newer. On older Node, set `UPSTOX_API_KEY` and `UPSTOX_API_SECRET` in the shell instead.)
3. Open <http://localhost:8080/upstox/login> **on the computer running the server** (or use the **Log in to Upstox** button in the page's banner) and log in to Upstox. You land back on the app with real-time data.

Upstox access tokens expire at about 3:30 AM IST every day, so log in once each trading day. The server keeps the token in `.upstox-token.json` (readable only by you, ignored by git), so restarting the server does not log you out. If the token expires or Upstox rejects it, the app falls back to Yahoo and shows the login button again.

How it stays live:

- **Ticks**: one WebSocket subscription for every stock and index in `universe.json` (Node 22+). The page picks up new prices every 2 seconds.
- **If the stream drops** or goes quiet for a minute while NSE is open, the server polls Upstox quotes every 3 seconds and retries the stream after 5 minutes. On Node 18 to 21 it polls all the time, which is still real-time to within a few seconds.
- **Candles**: 200 days of daily history once a day, plus intraday 1m / 3m / 5m / 15m candles from Upstox.

Notes:

- The access token can also place orders on your account. Market Radar only calls market-data endpoints. Never share the token file.
- If you open the app from another device (`HOST=0.0.0.0`), log in from the server computer, or set `UPSTOX_REDIRECT_URI` to the address you use (for example `http://192.168.1.20:8080/upstox/callback`) and add that exact URL to your Upstox app.
- Symbols that Upstox does not recognise are listed in the page's banner. Stock names are matched to Upstox instrument keys using Upstox's daily NSE instruments file.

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
| `REFRESH_SECONDS` | 60 | How often the server reloads stock prices on weekdays from 09:00 to 16:00 IST |
| `CLOSED_REFRESH_SECONDS` | 900 | The same overnight and at weekends, when prices do not change |
| `CONCURRENCY` | 8 | Parallel requests to Yahoo |
| `TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHAT_ID` | unset | Turn on Telegram alerts |
| `UPSTOX_API_KEY` / `UPSTOX_API_SECRET` | unset | Your Upstox app's credentials; turns on the Upstox login |
| `UPSTOX_REDIRECT_URI` | `http://localhost:PORT/upstox/callback` | Must match the Redirect URL in your Upstox app |
| `UPSTOX_ACCESS_TOKEN` | unset | Use a token you already have instead of logging in through the page |
| `UPSTOX_TOKEN_FILE` | `.upstox-token.json` | Where the daily login is saved |
| `UNIVERSE_FILE` | `public/universe.json` | Use a different stock list |
| `NSE_FNO_URL` | NSE's `fo_mktlots.csv` | Where to read the F&O list; `off` skips NSE and uses Upstox's file or the built-in list |

### Change the stock list

Edit `public/universe.json`. Sectors are plain lists of NSE symbols (the server adds `.NS` for Yahoo and looks up the Upstox instrument key). Each index has a `yahoo` symbol and an `upstox` instrument key. If a symbol is renamed or delisted, the page lists it in a banner so you can fix it. Index constituents change a few times a year, so check the lists against NSE now and then.

The **F&O** list keeps itself current. Each morning the server reads NSE's F&O lot-size file. If NSE doesn't answer, it reads the stocks with futures from Upstox's public instruments file, which needs no login. If neither works, it uses the list in `universe.json`. The server console says which source it used (for example `[f&o] 213 stocks from NSE`). A stock newly added to F&O that is in none of the sectors still appears in the F&O table and in the heatmap's **F&O only** view, under "Other F&O"; add it to a sector in `universe.json` to place it properly.

With Yahoo, every refresh fetches each stock separately: about 240 requests a minute while NSE is open. If the server console starts showing Yahoo errors such as HTTP 429, refresh less often with `REFRESH_SECONDS=120`. Upstox fetches all prices in one request.

## How the numbers are calculated

- **% change**: last price vs the previous session's close.
- **RVol**: today's volume / 20-day average volume, pro-rated for how much of the 09:15 to 15:30 session has passed.
- **Signal arrow**: up when green and in the top 40% of the day's range; down when red and in the bottom 40%.
- **Sector strength**: equal-weight average % change of the sector's stocks.
- **10 / 50-day breakout**: first daily close above the prior 10 / 50-session high (or below the low), within the last 5 sessions.
- **Reversal**: RSI(14) under 32 in the previous 3 sessions, then a green candle closing above the prior high (mirror image above 68 for bearish).
- **Sentiment dial**: average of votes from price vs VWAP, EMA 9 vs 21, RSI 14, MACD histogram, trend ribbon, move since open, member breadth, and put-call ratio. +60 and above is strong buy, +20 buy, −20 to +20 neutral.
- **Trend ribbon** (one of the sentiment votes): EMA 21 of close with a 2× ATR(10) trailing stop that only moves with the trend. A close through the stop flips the trend.

All of this lives in `public/js/analytics.js`, shared by the browser and the bot.

## Backtest the Top picks

```bash
node backtest.js                 # the last 30 days
node backtest.js --days 20 --csv trades.csv
```

It downloads 5-minute candles for the four indices, India VIX and every index member from Yahoo Finance (which keeps 5-minute bars for 60 days), then replays the Top picks rules bar by bar and prints win rate, average win and loss, return per trade and profit factor for each index. It gives three ways of taking the picks: each new pick as it appears, a pick whenever none is open on that index, and only the first pick of the day. `--csv` writes every trade. `--cost` sets fees and slippage in % of premium per side (default 0.75).

What it replays exactly: the sentiment signals on the prior and current session (with member breadth), the ±20 threshold, skipping an expiry-day contract (holidays move an expiry a day earlier), and the stop and target rules. One trade per index at a time, entries from 09:20 to 14:45 IST, everything closed by 15:15; when one bar touches both the stop and the target, the stop counts.

What it approximates, because past option chains are not free: the strike is the at-the-money one, its premium is a Black-Scholes price at India VIX scaled by each index's volatility against Nifty's, and the put-call ratio vote is left out. So the OI parts of the score (OI shift, build-up, liquidity, room, IV) are not tested. Past option prices for expired contracts come from Upstox's expired-instruments API, which needs an Upstox Plus plan.

## Data sources and limits

- **NSE stocks and indices**: Upstox when you are logged in (real-time). Otherwise the Yahoo Finance chart API: free, but delayed (typically up to 15 minutes for NSE) and unofficial.
- **F&O stock list**: NSE's lot-size file, else Upstox's instruments file, else `universe.json` (see above).
- **Option chain**: Upstox when logged in, for indices and F&O stocks and any listed expiry. Otherwise nseindia.com, which frequently blocks automated requests; when it does, the chain says so and retries on the next refresh. Sensex options need Upstox.
- Exchange holidays are not modelled.
- Without the server (for example, the hosted preview) the page runs on simulated data and labels it as such everywhere.

## Project layout

```
server.js            HTTP server, caching, refresh loop, bot scheduling
lib/providers.js     Yahoo and NSE fetchers
lib/upstox.js        Upstox login, candles, quotes, option chain and tick stream
lib/bot.js           Alert detection and Telegram sender
lib/backtest.js      Replays the Top picks rules on past candles (run with backtest.js)
public/index.html    The app
public/js/app.js     Screens and interaction
public/js/analytics.js  Indicators, scans, sentiment, treemap layout
public/js/charts.js  Canvas candlestick chart, gauge, sparklines
public/js/data.js    Live API client with simulated fallback
public/js/demo.js    Simulated market for offline use
public/universe.json Sectors and indices
test/                node --test suites (npm test)
```

## Not included

This is a scanner and alert bot. It does not place orders. Adding execution means connecting a broker API with your own credentials and risk controls; do that only after paper-trading the signals.

Signals are mechanical filters for research, not investment advice.
