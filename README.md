# Market Radar

A self-hosted scanner for the Indian stock market (NSE, plus the Sensex), in the spirit of the sector-heatmap tools traders use. It shows:

| Screen | What you get |
|---|---|
| **Dashboard** | The home screen, with the market at a glance. Cards for Nifty 50, Bank Nifty, Fin Nifty, Sensex and India VIX show the price, the day's change, an intraday chart against the previous close (hover for the price at any time), the day range and each index's sentiment. Below them: advancers against decliners with a histogram of how far stocks moved, the current Index picks and Stock picks (or how close each index and top mover is to one), a tile per sector coloured by its move, top gainers, top losers and unusual volume with 20-day sparklines, and the latest swing signals. Tap an index for its sentiment, a sector for its table, a stock for its chart. |
| **Sectors** | Heatmap of ~240 NSE stocks, including every F&O stock, grouped into 22 sectors (tile size = turnover or size of move, colour = % change). Switch the heatmap to **F&O only** to see just the F&O stocks, each once in its sector. Also a sector strength ranking, most active stocks, and a sortable table per sector with LTP, % change, relative volume (RVol) and a signal arrow; the **F&O** table lists all F&O stocks and comes first. One search box finds a stock in every table at once. Tap any stock for its daily chart. |
| **Index picks** | The best index options to buy right now, recalculated every minute. Nifty 50 by default, with up to four of its strikes; choose Bank Nifty, Fin Nifty or Sensex the same way, or **All indices** for the best four across them (at most two per index). The choice is remembered. An index gets a pick when its 5-minute sentiment score holds beyond ±40 for two bars in a row and its trend ribbon, price against its session average and member breadth all agree (calls up, puts down). New entries from 09:45 to 13:30 IST; outside those hours picks show as **Watch**. Strikes from two in the money to three out of the money are scored out of 100 for trend strength, the OI shift near the money, the option's own build-up (price and OI), liquidity, delta, room to the next OI wall and IV. Each pick shows the last price, a bar from stop loss to target with the price now and the profit-lock step, the score broken into its seven parts, a stop loss and a target (set on the index from the trend ribbon or ATR, carried to the premium by delta), when to move the stop into profit, reward to risk, the cost of one lot (with Upstox), when it appeared and the reasons. Contracts expiring today or tomorrow are skipped for the next expiry. A card per index ticks off every check (option chain, enough bars, sentiment beyond ±40, held for two bars, trend ribbon, VWAP and breadth agreeing, entry hours), so you can see what an index is waiting for. A rule-based screen, not advice. |
| **Stock picks** | The same picks for options on F&O stocks such as Tata Steel, Tata Motors, Adani Enterprises and Reliance, on their own tab. Checking every F&O stock's option chain each minute would take hundreds of requests, so the day's F&O movers (0.5% or more) are first ranked by the size of the move, where they trade in the day's range, volume against usual, their side of the 20-day EMA and their sector's move. The top ten, plus up to eight stocks you pin, then go through the Index picks checks on their own 5-minute candles (sector breadth stands in for member breadth) and strike scoring, one strike per stock, top six shown. Stops and targets are set on the stock's price. Each shortlisted stock gets a card with its checks and why it was shortlisted. **These rules were tuned on index options and are not backtested on stocks**: stock options are less liquid and react to company news. |
| **Order flow** | Every F&O stock's session on one screen. A **session fan** draws each stock's change since the previous close through the day (green above zero, red below; hover for a name, tap to inspect). **Tiles** for the bullish and bearish sides show volume at price for today, with an estimated bought/sold split, the value area, the busiest price, VWAP and any nearby **order block** (the last opposite bar before a sharp breakout move). Each tile also shows the **futures build-up** (long build-up, short covering, short build-up, long unwinding) and a **flow score** out of 100 from five signals: price against VWAP, price against the busiest price, the share bought, futures OI and bids against offers in the order book. Sort by move, score or nearness to an order block, and filter by side or sector. An inspector shows the chosen stock's 5-minute chart with its order blocks, a large volume profile and each signal. OI and the order book need Upstox. The split is estimated from candles, and the screen is not backtested. |
| **Index sentiment** | Intraday candles for Nifty 50, Bank Nifty, Fin Nifty or Sensex (1m / 3m / 5m / 15m) with VWAP and EMA 21, a buy/sell sentiment dial built from 8 indicators, and an open-interest-by-strike chart with PCR, max pain, support and resistance from the option chain (Upstox, or NSE without it). |
| **Swing scanner** | 10-day breakouts, 50-day breakouts and a reversal radar from daily candles, as cards with sparklines and % move since the signal. Filter to **F&O only** for stocks you can trade in futures and options. |
| **Option chain** | Full chain for Nifty, Bank Nifty, Fin Nifty, Sensex and every F&O stock: calls and puts side by side with OI (and bars), change in OI, volume, IV, LTP and its change, in-the-money shading, the spot price line, and totals. Pick any expiry; show ±10, ±20 or all strikes. Above the table: put-call ratio, max pain, ATM IV, and support and resistance from the highest put and call OI, plus the lot size from Upstox. Open it from the tab, from a stock's popup (**Option chain** button) or from the OI panel on Index sentiment. |
| **Backtest** | `node backtest.js` replays the Index picks rules on up to seven weeks of 5-minute index candles and reports the win rate, return per trade and profit factor, for the current rules or any variation (see below). |
| **Alert bot** | New 10-day and 50-day breakouts and reversals appear in the alerts panel, as browser notifications, and optionally in Telegram. |

No dependencies: just Node.js 18 or newer (22 or newer for Upstox tick streaming).

Prices come from Yahoo Finance (free, delayed) until you [connect Upstox](#real-time-data-from-upstox), which switches the whole app to real-time data.

## Run it

```bash
cd market-radar
node server.js
```

Open <http://localhost:8080>. The first load fetches every symbol from Yahoo Finance and takes 10 to 30 seconds; until then the page shows simulated data with a yellow banner.

The page refreshes everything on screen every minute by itself. The ticker under the tabs starts with whether NSE is open and how long until it closes or opens, shows each index with a small intraday chart (prices flash green or red as they change), and ends with a countdown to the next refresh and a **Refresh** button. With Upstox connected, prices also stream in between refreshes.

The page has a dark and a light theme: switch with the sun or moon button next to the alerts bell. Your choice is remembered in the browser.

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
- **Order flow**: 5-minute candles for every F&O stock, fetched one stock at a time so each is refreshed every 6 minutes in session (about 36 requests a minute, inside Upstox's candle limit of about 2,000 per 30 minutes). Live ticks keep the latest bar current in between and supply the bid and ask quantity waiting and the average traded price. Futures open interest comes from one batch quote a minute. The previous close's OI is fetched once a day per contract, one a second. Without Upstox, the screen uses Yahoo's delayed 5-minute candles, refreshed every 5 minutes, and leaves out OI and the order book.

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
| `FLOW_RATE` | 1.5 | Order flow: candle requests started per second while it catches up (each stock is still refreshed only every 6 minutes) |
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

## Backtest the Index picks

```bash
node backtest.js                                   # the last 30 days, with the screen's rules
node backtest.js --from 2026-10-19 --to 2026-11-06 --csv trades.csv
node backtest.js --rules original                  # the first version of the rules, for comparison
node backtest.js --min-score 50 --confirm 3        # try a change (see below for every flag)
node backtest.js --data candles.json               # download once into that file, then reuse it
```

It downloads 5-minute candles for the four indices, India VIX and every index member from Yahoo Finance (which keeps 5-minute bars for the last 60 days, so the earliest start is about 49 days back), then replays the Index picks rules bar by bar and prints, per index, the win rate before and after costs, average win and loss, return per trade, profit factor and how trades ended (target, profit lock, stop or 15:15). `--csv` writes every trade.

Flags: `--policy fresh|every|first` (take each pick as it appears, which is the default; take one whenever none is open on that index; only the first of the day), `--min-score`, `--confirm` (bars in a row), `--agree ribbon,vwap,breadth` or `none`, `--start 09:45` and `--end 13:30` (entry hours), `--target 2` (in risks), `--lock 0.75,0.25` or `none`, `--roll 1` (days before expiry to switch to the next one) and `--cost 0.75` (fees and slippage, % of premium per side).

What it replays exactly: the sentiment signals on completed bars of the prior and current session (with member breadth), the direction rules, the entry hours, the expiry choice (holidays move an expiry a day earlier) and the stop, target and profit-lock rules. One trade per index at a time; when one bar touches both the stop and the target, the stop counts.

What it approximates, because past option chains are not free: the strike is the at-the-money one, its premium is a Black-Scholes price at India VIX scaled by each index's volatility against Nifty's, and the put-call ratio vote is left out. So the OI parts of the score (OI shift, build-up, liquidity, room, IV) are not tested. Past option prices for expired contracts come from Upstox's expired-instruments API, which needs an Upstox Plus plan.

### How the rules were tuned

The first version (sentiment beyond ±20, nothing else, entries 09:20 to 14:45, no profit lock) won 42% of 261 trades after costs from 19 October to 7 December 2026 and lost 1.2% of the premium per trade on average. 8,100 combinations of threshold, confirmation, agreeing factors, entry hours, target, profit lock and expiry roll were run on 19 October to 6 November and checked on 9 November to 7 December. The single best combinations on the first period did not hold up on the second, so the screen uses the changes that helped in both periods instead, and that also held for every index and every way of taking picks:

| Rules | Period | Trades | Won after costs | Per trade after costs | Profit factor |
|---|---|---|---|---|---|
| First version | 19 Oct – 6 Nov | 119 | 40.3% | −3.6% | 0.76 |
| First version | 9 Nov – 7 Dec | 142 | 43.0% | +0.8% | 1.09 |
| Current | 19 Oct – 6 Nov | 72 | 52.8% | +4.3% | 1.46 |
| Current | 9 Nov – 7 Dec | 69 | 56.5% | +4.0% | 1.56 |

Seven weeks is a small sample (resampling the days puts the current rules' win rate anywhere from about 41% to 68%), the premiums are modelled, and the rules were chosen after seeing both periods. Paper-trade the picks and rerun the backtest every week or two before trusting them with money.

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
lib/upstox.js        Upstox login, candles, quotes, option chain, futures and tick stream
lib/flow.js          Order flow book: 5-minute candles for the F&O stocks, kept current from ticks
lib/bot.js           Alert detection and Telegram sender
lib/backtest.js      Replays the Index picks rules on past candles (run with backtest.js)
public/index.html    The app
public/js/app.js     Screens and interaction
public/js/analytics.js  Indicators, scans, sentiment, picks, volume profile, order blocks, treemap layout
public/js/charts.js  Canvas candlestick chart with order-block zones, session fan, gauge, sparklines
public/js/data.js    Live API client with simulated fallback
public/js/demo.js    Simulated market for offline use
public/universe.json Sectors and indices
test/                node --test suites (npm test)
```

## Not included

This is a scanner and alert bot. It does not place orders. Adding execution means connecting a broker API with your own credentials and risk controls; do that only after paper-trading the signals.

Signals are mechanical filters for research, not investment advice.
