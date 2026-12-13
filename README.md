# Market Radar

A self-hosted scanner for the Indian stock market (NSE, plus the Sensex), in the spirit of the sector-heatmap tools traders use. It shows:

| Screen | What you get |
|---|---|
| **Dashboard** | The home screen, with the market at a glance. Cards for Nifty 50, Bank Nifty, Fin Nifty, Sensex and India VIX show the price, the day's change, an intraday chart against the previous close (hover for the price at any time), the day range and each index's sentiment. Below them: advancers against decliners with a histogram of how far stocks moved, the current Index picks and Stock picks (or how close each index and top mover is to one), a tile per sector coloured by its move, top gainers, top losers and unusual volume with 20-day sparklines, and the latest swing signals. Tap an index for its sentiment, a sector for its table, a stock for its chart. |
| **Star pick** | The strictest screen: the stock picks that the whole market also backs, at most three, ranked. A Stock pick becomes a star only when Nifty 50's sentiment is ±20 or more the trade's way, about 65% or more of the Nifty 50 stocks move the same way, the stock's own sector is up (or down) 0.5% or more, its volume is at least 1.5 times usual, it is 10:30 IST or earlier, and none of the live checks is against it: futures build-up, the option's own build-up, the OI shift near the money, today's news reading and bids against offers. Each star card shows the option, stop loss, target and profit lock from Stock picks, a star score out of 100 and every check ticked or crossed. The screen also lists today's stars (followed from the option chain once a minute), what each other stock pick is missing, and how star picks did in the backtest. **It does not promise a profit**: in the backtest star picks won 57.5% of trades after costs against 46.8% for the other stock picks, so about four in ten still lost. See [Star pick](#star-pick). |
| **Book picks** | F&O trade plans built from the rules in well-known trading books, each card labelled with its book and author: John Murphy's trend pullback, the volume breakout from Jack Schwager and Murphy, a quiet-range squeeze from Sheldon Natenberg and Lawrence McMillan (daily bars), and James Dalton's value area 80% rule (today's 5-minute bars). Each setup gets an entry, stop, target and time exit on the stock, then an option trade chosen the way the options books describe: a structure that fits current option prices (IV against the stock's 20-day historical volatility and its IV rank), an expiry with enough time left, legs placed at the setup's target or stop, and a number of lots from your capital and risk per trade, sized on the loss if the stock hits its stop. Cards show the legs, maximum profit and loss, the loss at the stop, breakevens, chance of profit, time decay a day, Nifty's trend, today's futures build-up and the rule's own backtest line, with a button that opens the trade in the strategy builder. Every other setup is listed with why it is not a pick. **The backtest says plainly that these rules have no edge on their own**: taken mechanically on every F&O stock they lost 0.06 to 0.25 R a trade after costs. See [Book picks](#book-picks). |
| **Sectors** | Heatmap of ~240 NSE stocks, including every F&O stock, grouped into 22 sectors (tile size = turnover or size of move, colour = % change). Switch the heatmap to **F&O only** to see just the F&O stocks, each once in its sector. Also a sector strength ranking, most active stocks, and a sortable table per sector with LTP, % change, relative volume (RVol) and a signal arrow; the **F&O** table lists all F&O stocks and comes first. One search box finds a stock in every table at once. Tap any stock for its daily chart. |
| **Index picks** | The best index options to buy right now, recalculated every minute. Nifty 50 by default, with up to four of its strikes; choose Bank Nifty, Fin Nifty or Sensex the same way, or **All indices** for the best four across them (at most two per index). The choice is remembered. An index gets a pick when its 5-minute sentiment score holds beyond ±40 for two bars in a row and its trend ribbon, price against its session average and member breadth all agree (calls up, puts down). New entries from 09:45 to 13:30 IST; outside those hours picks show as **Watch**. Strikes from two in the money to three out of the money are scored out of 100 for trend strength, the OI shift near the money, the option's own build-up (price and OI), liquidity, delta, room to the next OI wall and IV. Each pick shows the last price, a bar from stop loss to target with the price now and the profit-lock step, the score broken into its seven parts, a stop loss and a target (set on the index from the trend ribbon or ATR, carried to the premium by delta), when to move the stop into profit, reward to risk, the cost of one lot (with Upstox), when it appeared and the reasons. Contracts expiring today or tomorrow are skipped for the next expiry. A card per index ticks off every check (option chain, enough bars, sentiment beyond ±40, held for two bars, trend ribbon, VWAP and breadth agreeing, entry hours), so you can see what an index is waiting for. A rule-based screen, not advice. |
| **Stock picks** | The same picks for options on F&O stocks such as Tata Steel, Tata Motors, Adani Enterprises and Reliance, on their own tab. Checking every F&O stock's option chain each minute would take hundreds of requests, so the day's F&O movers (0.5% or more) are first ranked by the size of the move, where they trade in the day's range, volume against usual, their side of the 20-day EMA and their sector's move. The top ten, plus up to eight stocks you pin, then go through the Index picks checks on their own 5-minute candles (sector breadth stands in for member breadth) and strike scoring, one strike per stock, top six shown. New stock entries stop at 11:00 IST, earlier than the 13:30 for indices, because later stock picks lost money in the backtest. Stops and targets are set on the stock's price. Each shortlisted stock gets a card with its checks and why it was shortlisted. The rules were tuned on index options; a panel on the screen shows how they did when **backtested on every F&O stock** (see [Backtest the Stock picks](#backtest-the-stock-picks)). Stock options are less liquid and react to company news. |
| **News** | The stocks that the day's market news is likely to move, and which stocks are moving the indices. **Index movers** shows, for Nifty 50 or Bank Nifty, how many index points each member is adding or taking away today (its weight in the index × its move), in two columns with each stock's trend on hover. **Stocks in the news** collects headlines published since the previous session's close from free market news feeds, matches them to stocks by company name, and reads each headline with built-in word rules: positive, negative or neutral for the stock, how strongly (minor, notable or major) and a short reason, free and with no API key. Each stock shows its reading, its headlines with links to the articles, whether the price is moving with or against the news, and its trend: today's move, 5 and 20 sessions, volume against usual and a 20-session price line. Sort by news impact or by today's move, or show only positive or negative stocks. **Market headlines** lists the news about the market as a whole (foreign investor flows, interest rates, the rupee, crude oil and more), each read the same way. See [How headlines are read](#how-headlines-are-read). |
| **Order flow** | Every F&O stock's session on one screen, led by a **flow board**: a **session fan** draws each stock's change since the previous close through the day (green above zero, red below; hover for a name, tap to inspect) and ends in a split column with a bar per stock and the count up and down; curved links run from there to the top twelve bullish and bearish stocks as numbered tiles (ranked by the sort you choose), and the top two each way get a **setup card** with the flow score, the day's change, a price chart with VWAP, the nearest support and resistance (from today's high, low, open, VWAP, busiest price and value area, the previous session, order blocks and the average daily range), the order-block zone, futures build-up with the change in OI, and reward to risk. Below the board, full **tiles** for the bullish and bearish sides show volume at price for today, with an estimated bought/sold split, the value area, the busiest price, VWAP and any nearby **order block** (the last opposite bar before a sharp breakout move). Each tile also shows the **futures build-up** (long build-up, short covering, short build-up, long unwinding) and a **flow score** out of 100 from five signals: price against VWAP, price against the busiest price, the share bought, futures OI and bids against offers in the order book. Sort by move, score or nearness to an order block, and filter by side or sector. An inspector shows the chosen stock's 5-minute chart with its order blocks, a large volume profile and each signal. OI and the order book need Upstox. The split is estimated from candles, and the screen is not backtested. |
| **Index sentiment** | Intraday candles for Nifty 50, Bank Nifty, Fin Nifty or Sensex (1m / 3m / 5m / 15m) with VWAP and EMA 21, a buy/sell sentiment dial built from 8 indicators, and an open-interest-by-strike chart with PCR, max pain, support and resistance from the option chain (Upstox, or NSE without it). |
| **Swing scanner** | 10-day breakouts, 50-day breakouts and a reversal radar from daily candles, as cards with sparklines and % move since the signal. Filter to **F&O only** for stocks you can trade in futures and options. |
| **Options: Chain** | Full chain for Nifty, Bank Nifty, Fin Nifty, Sensex and every F&O stock: calls and puts side by side with OI (and bars), change in OI, volume, IV, LTP and its change, in-the-money shading, the spot price line, and totals. Pick any expiry; show ±10, ±20 or all strikes. Above the table: put-call ratio, max pain, ATM IV, and support and resistance from the highest put and call OI, plus the lot size from Upstox. Open it from the **Options** tab, from a stock's popup (**Option chain** button) or from the OI panel on Index sentiment. |
| **Options: Strategy builder** | Build a strategy from 14 ready-made ones (long call, bull call spread, iron condor, short straddle and more, grouped by view) or from your own legs: buy or sell, call, put or future, strike, lots and entry price, for any index or F&O stock. A payoff chart at expiry and on a date you choose, with an IV shift and the ±1σ range to expiry; net premium, maximum profit and loss, reward to risk, breakevens, chance of profit, P&L at the last prices and the Greeks of the whole position. With Upstox, the exchange margin for the legs from Upstox's margin calculator (nothing is ordered). A **position-size** calculator turns your capital, risk per trade and an optional stop into a number of lots and can apply it to the legs. |
| **Options: Volatility** | For any index or F&O stock: the expected move today and to expiry drawn on the day's chart, the at-the-money straddle through the session (or any strike), the IV smile with the 25-delta risk reversal, the term structure across expiries, IV rank and percentile, a history of India VIX, at-the-money IV and 20-day historical volatility, and a scan of F&O stocks by IV rank (or IV against HV while the history builds up). |
| **Options: OI & futures** | Change in open interest by strike since yesterday, since the open, over the last hour or the last 15 minutes; the put-call ratio and call and put OI through the session; gamma levels by strike with the flip level and the call and put walls; the expiry week (straddle, max pain, and each futures contract's basis, cost of carry and rollover); FII, Pro and Client positioning in index futures from NSE's participant-wise open interest; stock futures OI spurts by build-up; and unusual options activity across every F&O stock's chain (tap one for its chain). |
| **Positions** | Today's Upstox positions, read only: live P&L, IV, delta and theta per position and in total, a payoff chart per underlying, and a button that opens them in the strategy builder. **Risk alerts**: a P&L floor or target for the day, or a price level on an index or stock, sent once to Telegram and the alerts panel when hit. Market Radar never places, changes or cancels an order. |
| **Positions: Journal** | Log trades with their setup, side, quantity, entry, exit, fees and notes, or import today's closed Upstox positions. Net P&L, win rate, profit factor, expectancy and maximum drawdown, an equity curve, and what works by setup, weekday or hour; filter by period or setup and export to CSV. Kept in a file next to the server (or in the browser without one). |
| **Backtest** | `node backtest.js` replays the Index picks rules on up to seven weeks of 5-minute index candles and reports the win rate, return per trade and profit factor, for the current rules or any variation; `node backtest.js --stocks` does the same for Stock picks on every F&O stock and marks which trades were star picks; `node backtest.js --books` replays the Book picks rules on two years of daily candles and 60 days of 5-minute candles (see below). |
| **Alert bot** | New 10-day and 50-day breakouts and reversals, and your risk alerts, appear in the alerts panel, as browser notifications, and optionally in Telegram. |

No dependencies: just Node.js 18 or newer (22 or newer for Upstox tick streaming). Nothing to install and no paid services.

Prices come from Yahoo Finance (free, delayed) until you [connect Upstox](#real-time-data-from-upstox), which switches the whole app to real-time data.

## Run it

```bash
cd market-radar
node server.js
```

Open <http://localhost:8080>. The first load fetches every symbol from Yahoo Finance, which takes a few seconds; until then the page shows simulated data with a yellow banner. Order flow fills in over about a minute.

**Restarts start warm.** The server saves the latest prices and the day's order-flow candles to `.market-cache.json` every 5 minutes and when you stop it (Ctrl+C), and reads them back when it starts. The page then has data at once, and the server fetches only what is out of date. With Upstox, the 200 days of daily history are fetched once a day rather than at every start. Order flow comes back only on the day it was saved, so a board never mixes two days; prices saved more than four days earlier are not used.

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
- **Order flow**: 5-minute candles for every F&O stock, fetched four a second until every stock has some (about a minute), then each stock again every 6 minutes in session (about 36 requests a minute, inside Upstox's candle limit of about 2,000 per 30 minutes). Live ticks keep the latest bar current in between and supply the bid and ask quantity waiting and the average traded price. Futures open interest comes from one batch quote a minute. The previous close's OI is fetched once a day per contract, one a second. Without Upstox, the screen uses Yahoo's delayed 5-minute candles, refreshed every 5 minutes, and leaves out OI and the order book.

Notes:

- The access token can also place orders on your account. Market Radar only reads: market data, your positions (for the Positions screen and risk alerts) and Upstox's margin calculator (for the strategy builder). It never places, changes or cancels an order. Never share the token file.
- **Option sweep**: in the background the server reads one F&O option chain at a time (every 3 seconds with Upstox, 20 without) for unusual activity, stock IVs and the IV history, and records each index's nearest chain every minute (every three without Upstox) for the OI screens. Today's snapshots are saved, so a restart keeps them.
- If you open the app from another device (`HOST=0.0.0.0`), log in from the server computer, or set `UPSTOX_REDIRECT_URI` to the address you use (for example `http://192.168.1.20:8080/upstox/callback`) and add that exact URL to your Upstox app.
- Symbols that Upstox does not recognise are listed in the page's banner. Stock names are matched to Upstox instrument keys using Upstox's daily NSE instruments file.

### Open the demo from a link

The repository publishes `public/` to GitHub Pages on every push to `main` (`.github/workflows/pages.yml`), so the app opens in any browser at **https://sathwikdunaboina.github.io/market-radar/**. Turn it on once: on GitHub, open the repository's **Settings > Pages**, set **Build and deployment > Source** to **GitHub Actions**, then re-run the latest "Publish the demo to GitHub Pages" run from the **Actions** tab (or push any change).

That page has no server behind it, so every screen runs on **simulated data**. For real prices, use the live link below or run `node server.js` yourself.

### A live link with a PIN

The server can ask for a PIN before showing anything: set `APP_PIN` (any length; 6 or more digits is much harder to guess than 4). A correct PIN keeps that browser logged in for 30 days. Wrong PINs are limited: after 5 from one address it waits 15 minutes, and after 20 from anywhere within an hour no new login is accepted until the hour ends (browsers already logged in carry on). Open `/logout` to log a browser out; changing `APP_PIN` logs every browser out.

To host it free on [Render](https://render.com) with that PIN (`render.yaml` holds the settings):

1. Sign up at render.com (a GitHub login works), then choose **New > Blueprint** and pick this repository.
2. When asked, enter your PIN as `APP_PIN`. Leave the Upstox fields empty for now. `SESSION_SECRET` is generated for you.
3. Wait for the first deploy, then open the address Render gives the service (something like `https://market-radar.onrender.com`) and enter the PIN.
4. For real-time data: in your Upstox developer app, set the Redirect URL to that address followed by `/upstox/callback`. In Render, under the service's **Environment**, fill in `UPSTOX_API_KEY`, `UPSTOX_API_SECRET` and `UPSTOX_REDIRECT_URI` (the same callback address) and save; the service restarts. Then open `/upstox/login` on your address once each trading day.

Things to know about the free plan:

- **It sleeps** after 15 minutes with no visits; the next visit wakes it in about a minute, and the order flow then takes another minute or two to fill. While it sleeps there are no Telegram alerts or background checks. A free uptime monitor opening `/healthz` every 10 minutes keeps it awake; one service running all month fits in the free plan's 750 hours.
- **Its disk is wiped** on every restart, sleep and deploy: the Upstox login, IV history, risk alerts and the trade journal kept on the server are lost. Export the journal to CSV if you keep one there.
- **NSE blocks most cloud servers**, so without Upstox the option chains and NSE's F&O list may not load there; Yahoo prices still work.
- It uses about 100 MB of memory, well within the free plan's 512 MB.

The same PIN protects any other way of exposing the server, such as `HOST=0.0.0.0` on your network or a tunnel. With `REQUIRE_PIN=1` (set in `render.yaml`) the server refuses to show the app until `APP_PIN` is set, so a missing PIN never leaves it open.

### Open it on your phone

Run the server on a computer on the same Wi-Fi, listening on all interfaces:

```bash
HOST=0.0.0.0 node server.js          # macOS / Linux
set HOST=0.0.0.0 && node server.js   # Windows cmd
```

Then open `http://<your-computer's-IP>:8080` on the phone. Only do this on a network you trust.

The server sends the app's files gzipped and only sends them again when they have changed, so after the first visit a reload moves about 40 KB plus the data.

### Telegram alerts

1. In Telegram, message **@BotFather**, send `/newbot`, and copy the token.
2. Send any message to your new bot, then open `https://api.telegram.org/bot<TOKEN>/getUpdates` and copy `chat.id`.
3. Start the server with both values:

```bash
TELEGRAM_BOT_TOKEN=123:abc TELEGRAM_CHAT_ID=987654 node server.js
```

The bot stays quiet on its first scan after a restart, then sends each new setup once.

### How headlines are read

The News screen needs no setup. The server checks the news feeds every 10 minutes from 08:00 to 16:00 IST on weekdays (hourly otherwise), keeps the headlines published since the previous session's close, and matches each to stocks by company name, common short names (SBI, L&T, Airtel) and symbol. A stock that has moved 2% or more with no headline gets a Google News search of its own.

Each headline is then read with word rules in `public/js/headlines.js`: free, instant and the same every time.

- **Positive** phrases include wins an order or contract, profit up, results above estimates, turns profitable, upgrade, target price raised, buy rating, outlook raised, approval, buyback, dividend, bonus or split, promoter buying, pledge released, joining an index, expansion or launch, cutting debt, and relief from a court or regulator.
- **Negative** phrases include results below estimates, profit down, reporting a loss, write-downs and warnings, downgrade, target price cut, sell rating, outlook cut, losing an order, penalties, probes and raids, fraud, default or insolvency (strongest), a top executive leaving, stake sales and OFS, pledged shares, and fires, outages or shutdowns.
- **Neutral** news: fund raising, board meetings and results dates, mergers and acquisitions, block deals, a headline that only reports a price move, and a denial of a report.
- **Strength**: each rule is minor, notable or major. Words such as "record" or "largest", or a figure of 10% or more, add one; news in both directions takes one away, and balanced news is neutral. A denial or a court's relief cancels an allegation.
- **Market-wide** headlines (no stock named, or only how an index moved) are read for foreign and domestic fund flows, interest rates, the rupee, crude oil, inflation, growth, trade deals and tariffs.
- A headline naming more than three stocks is a list ("stocks to watch"), not news about each.

Hover over a headline's dot on the screen for the words a reading came from. Rules read words, not meaning, so they miss subtle or mixed news, sarcasm and context, and a headline naming two companies (a buyer and a seller, say) counts for both. To change a rule, edit its pattern in `public/js/headlines.js`; the headlines already kept are read again when the server restarts.

### Settings (environment variables)

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | 8080 | Web port |
| `HOST` | 127.0.0.1 | Use `0.0.0.0` to reach it from other devices |
| `APP_PIN` | unset | Ask for this PIN before showing anything (see [A live link with a PIN](#a-live-link-with-a-pin)) |
| `SESSION_SECRET` | unset | Extra secret for signing the login cookie; changing it logs every browser out |
| `REQUIRE_PIN` | unset | `1`: refuse to show the app while `APP_PIN` is empty |
| `TRUST_PROXY` | unset | `1` behind a host's proxy (Render and the like): read the visitor's address and https from its `X-Forwarded-*` headers |
| `REFRESH_SECONDS` | 60 | How often the server reloads stock prices on weekdays from 09:00 to 16:00 IST |
| `CLOSED_REFRESH_SECONDS` | 900 | The same overnight and at weekends, when prices do not change |
| `CONCURRENCY` | 8 | Parallel requests to Yahoo |
| `FLOW_RATE` / `FLOW_PARALLEL` | 4 / 4 | Order flow: candle requests started per second while it catches up, and how many at once (each stock is still refreshed only every 6 minutes). Lower them if the console shows HTTP 429 errors |
| `MARKET_CACHE_FILE` | `.market-cache.json` | Where prices and the day's order flow are saved for a warm restart; `off` turns it off |
| `TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHAT_ID` | unset | Turn on Telegram alerts |
| `UPSTOX_API_KEY` / `UPSTOX_API_SECRET` | unset | Your Upstox app's credentials; turns on the Upstox login |
| `UPSTOX_REDIRECT_URI` | `http://localhost:PORT/upstox/callback` | Must match the Redirect URL in your Upstox app |
| `UPSTOX_ACCESS_TOKEN` | unset | Use a token you already have instead of logging in through the page |
| `UPSTOX_TOKEN_FILE` | `.upstox-token.json` | Where the daily login is saved |
| `UNIVERSE_FILE` | `public/universe.json` | Use a different stock list |
| `NSE_FNO_URL` | NSE's `fo_mktlots.csv` | Where to read the F&O list; `off` skips NSE and uses Upstox's file or the built-in list |
| `SWEEP` | on | `off` stops the background sweep of F&O option chains (unusual activity, stock IVs, IV history) |
| `SWEEP_SECONDS` | 3 with Upstox, 20 without, 60 outside market hours | Seconds between option chains in the sweep |
| `NSE_PARTICIPANT_URL` | NSE's `fao_participant_oi_{DDMMYYYY}.csv` | Where to read participant-wise open interest; `off` turns it off |
| `IV_HISTORY_FILE` / `OI_HISTORY_FILE` / `PARTICIPANTS_FILE` | `.iv-history.json` / `.oi-history.json` / `.participants.json` | Where the server keeps each session's IV, today's chain snapshots and the participant data |
| `RISK_ALERTS_FILE` / `JOURNAL_FILE` | `.risk-alerts.json` / `.journal.json` | Where your risk alerts and trade journal are kept |
| `NEWS` | on | `off` turns the News screen's headlines off (Index movers still work) |
| `NEWS_FEEDS` | Zerodha Pulse, Economic Times markets, Mint markets, Google News | The news feeds, one per line or separated by commas, each `Name\|URL` or just a URL (RSS or Atom) |
| `NEWS_MINUTES` | 10 | Minutes between news checks on weekdays from 08:00 to 16:00 IST (hourly otherwise) |
| `NEWS_SEARCH` | on | `off` stops the Google News search for stocks that moved 2% or more without a headline (up to 8 a check, each stock at most every 3 hours) |
| `NEWS_FILE` | `.news.json` | Where the day's headlines are kept |
| `NAMES_FILE` | `public/stock-names.json` | Company names used to match headlines to stocks |

### Change the stock list

Edit `public/universe.json`. Sectors are plain lists of NSE symbols (the server adds `.NS` for Yahoo and looks up the Upstox instrument key). Each index has a `yahoo` symbol and an `upstox` instrument key. If a symbol is renamed or delisted, the page lists it in a banner so you can fix it. Index constituents change a few times a year, so check the lists against NSE now and then.

A stock you add also needs its company name in `public/stock-names.json` for the News screen to match headlines to it; without one, the server uses the name Yahoo gives. Short names that people write instead of the company name (SBI, L&T, Airtel) are in the `ALIASES` list in `lib/news.js`. The `weights` under Nifty 50 and Bank Nifty are each member's share of the index in percent, used for Index movers (see below).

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
- **Index movers**: a member's points = the index's previous close × its weight × its % change. Weights come from `universe.json` and are refitted in the browser to the last 90 sessions of daily moves (least squares with no negative weights, kept close to the listed weights). The fit is used when it explains at least 97% of the index's daily moves (R² ≥ 0.97), otherwise the listed weights. NSE publishes exact weights only in monthly factsheets, so the points are estimates; the screen compares their sum with the index's actual move. The listed weights were fitted the same way to August to December 2026, which also showed Bank Nifty with 14 members (Yes Bank and Union Bank of India included).
- **News score**: each headline's reading (see [How headlines are read](#how-headlines-are-read)) counts +1 to +3 (positive, by strength) or −1 to −3 (negative); a stock's score is the sum over its headlines. Its reading is positive or negative when the score leans that way, mixed when both sides are equally strong, and neutral otherwise. The reason shown is from its strongest headline on that side. **News day**: from 08:00 IST on a weekday, headlines since the previous weekday's 15:30 close; before 08:00 and at weekends, the last weekday's.

- **Option prices and Greeks**: Black-Scholes with a 6.5% rate, at the IV the option chain reports (for your positions, IV solved from the last price). **Chance of profit** treats the underlying as lognormal at the at-the-money IV.
- **Expected move**: price × at-the-money IV × √(days ÷ 365) to expiry, or ÷ √252 for one session; about two times in three the price ends inside it.
- **IV rank and percentile**: where today's at-the-money IV sits between its lowest (0) and highest (100) recorded sessions, and the share of sessions it was lower. Stocks and other indices need ten recorded sessions; Nifty uses India VIX over a year.
- **Gamma levels**: gamma by strike in ₹ per 1% move, with call OI adding and put OI removing gamma (the usual convention; who holds each side is not published). The flip is where the total changes sign.
- **Cost of carry**: the future's premium over spot as a yearly rate to its expiry. **Rollover**: OI in later months' futures as a share of all months.
- **FII long %**: long index futures as a share of long plus short, from NSE's participant-wise open interest.
- **Journal**: profit factor is gross wins ÷ gross losses, expectancy the average P&L a trade, drawdown the largest fall from a peak of the equity curve.

All of this lives in `public/js/analytics.js`, shared by the browser and the server.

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

## Backtest the Stock picks

```bash
node backtest.js --stocks --data stocks.json --save   # download once, replay, and update the Stock picks screen
node backtest.js --stocks --data stocks.json --end 11:00 --from 2026-11-15
```

It downloads 5-minute and daily candles from Yahoo Finance for every stock in `universe.json`, Nifty and India VIX (about 480 requests, under a minute), then replays the Stock picks screen at every 5-minute close of every session it can (complete sessions only): each stock's snapshot and the sector averages as the screen computes them, the shortlist of the top ten F&O movers, the sentiment on each shortlisted stock's own candles with its home sector's breadth, the pick rules, the entry hours and the stop, target and profit-lock rules. Each new pick is bought, one trade per stock at a time, and marked a star or not by the [Star pick](#star-pick) market checks at its entry bar. `--save` writes the summary to `public/backtest-stocks.json`, which the Stock picks and Star pick screens show.

It takes the index backtest's rule flags (except `--policy`), plus `--shortlist 10`, `--max 6` (picks shown at a time) and `--min-move 0.5`. `--cost` defaults to 1.5% of the premium per side, twice the index figure, because stock option spreads are wider.

What it approximates: the strike is the at-the-money one on NSE's usual spacing for the price; the premium is a Black-Scholes price at India VIX times the stock's 20-day volatility against Nifty's (from daily closes, kept within 1 to 3 times); the screen ranks shortlisted stocks by their option chains, the backtest by the strength of the sentiment; monthly expiry on the last Tuesday; the put-call ratio vote is left out.

Results, 22 October to 9 December 2026 (33 sessions, 212 F&O stocks). The screen first used the index entry hours (09:45 to 13:30):

| Entries 09:45 to 13:30 | Trades | Won after costs | Per trade after costs | Profit factor |
|---|---|---|---|---|
| All | 915 | 46.6% | −0.4% | 0.95 |
| Entered 09:45 to 10:59 | 545 | 50.3% | +1.7% | 1.17 |
| Entered 11:00 to 12:14 | 200 | 38.5% | −4.1% | 0.57 |
| Entered 12:15 to 13:30 | 170 | 44.1% | −2.9% | 0.65 |

Picks taken after 11:00 lost money in both halves of the period (22 October to 16 November: −5.3% and −2.4% a trade for the two later slots; 17 November to 9 December: −2.9% and −3.3%), while earlier ones did −0.2% and +3.9%. So Stock picks now stop new entries at 11:00 (`STOCK_RULES.entryTo` in `public/js/analytics.js`); `node backtest.js --stocks` uses that by default:

| Entries 09:45 to 11:00 (the rule) | Trades | Won after costs | Per trade after costs | Profit factor |
|---|---|---|---|---|
| All | 558 | 49.6% | +1.4% | 1.14 |
| Calls | 382 | 52.9% | +2.8% | 1.31 |
| Puts | 176 | 42.6% | −1.7% | 0.85 |
| 22 Oct – 16 Nov | 299 | 47.2% | −0.5% | 0.96 |
| 17 Nov – 9 Dec | 259 | 52.5% | +3.6% | 1.40 |

The cut-off was chosen on these same weeks, so these figures flatter it, and the first half alone was about break-even. Calls beat puts here, which may only reflect the market's direction in these weeks. Rerun the backtest every few weeks (`node backtest.js --stocks --save` also updates the panels on the Stock picks and Star pick screens) and paper-trade before trusting stock picks with money.

## Star pick

No screen can pick options that are sure to make money, and this one does not claim to. Star pick is the strictest filter Market Radar has: it keeps only the stock picks that the rest of the market also backs, because in the backtest those won more often. It still loses: about four star picks in ten lost money after costs.

**How a star is chosen.** Every star starts as a Stock pick (strong F&O mover, trend, VWAP and sector agreeing, best strike from the option chain, within 09:45 to 11:00 IST). It must then pass five market checks, each kept because the stock picks that passed it did better than those that failed it in both halves of the backtest period (`STAR_RULES` and `starChecks` in `public/js/analytics.js`):

| Check | A star needs |
|---|---|
| Nifty 50 sentiment | +20 or more for a call, −20 or less for a put (the Index sentiment score on Nifty's 5-minute candles) |
| Nifty 50 breadth | (up − down) ÷ (up + down) of the Nifty 50 stocks at least 0.3 the trade's way: about 65% of them moving with it |
| The stock's sector | its average move 0.5% or more the trade's way |
| Volume | at least 1.5 times usual for the time of day |
| Time | 10:30 IST or earlier |

Then five live checks that cannot be backtested, because past futures OI, option chains, order books and news are not freely available. A star needs none of them against it; one that is flat or not loaded counts neither way (`starConfirms`): the futures build-up (Order flow), the option's own price and OI build-up, the OI shift near the money, today's news reading for the stock (News) and bids against offers (1.2 times either way). Stars are ranked by a star score out of 100, half the option's own pick score and half how strongly Nifty, its breadth, the sector, volume and the live checks lean the trade's way, and the top three are shown. Stop loss, target, profit lock and the 15:15 exit are the Stock pick's own.

**How star picks did.** `node backtest.js --stocks` marks each replayed stock pick a star or not by the five market checks at its entry bar. On the same 22 October to 9 December 2026 data as above:

| Group | Trades | Won after costs | Per trade after costs | Profit factor |
|---|---|---|---|---|
| Star picks | 146 | 57.5% | +4.2% | 1.47 |
| The other stock picks | 412 | 46.8% | +0.4% | 1.04 |
| Star calls | 103 | 61.2% | +7.6% | 2.19 |
| Star puts | 43 | 48.8% | −3.9% | 0.74 |
| Stars, 22 Oct – 16 Nov | 108 | 55.6% | +2.9% | 1.27 |
| Stars, 17 Nov – 9 Dec | 38 | 63.2% | +8.1% | 2.83 |

Read these with care:

- **Chosen on the same weeks they are tested on.** The checks and their levels were picked by looking at these 33 sessions, so the figures flatter them. A few weeks is a small sample.
- **Stars come in clusters and fail together.** They appeared on 18 of the 33 days, up to 24 in a day. On 22 October 8 stars came up and 1 won (−25% a trade). Take one or two, not every star on the screen.
- **Calls carried the result.** Star puts lost money; most of these weeks the market rose, so this may not hold in a falling market.
- **Premiums are modelled**, not real past prices, and stock options often have wide spreads.
- **The live checks are untested.** They only remove picks; whether that helps is unknown.
- **No index options.** Several extra checks were tried on the Index picks backtest; none improved them in both halves, so index options are never starred.

The screen also keeps today's stars in the browser and follows each one's premium from its option chain once a minute while the screen is open, against its stop, profit lock and target, so you can see how they are doing. Prices between those checks are not seen. Paper-trade before risking money, and never more than you can afford to lose.

## Book picks

A screen built from the trading books most often recommended for Indian F&O traders. Each rule below is the book's idea in our own words, named so you can read the original; nothing on the screen is quoted from the books. The setups are in `bookDaily` and `valueArea80`, the option choices in `bookStructure`, `bookExpiry`, `bookLegs` and `bookRisk` (`public/js/analytics.js`); the screen is `public/js/books.js`.

| Setup | Book | Rule |
|---|---|---|
| Trend pullback | John Murphy, *Technical Analysis of the Financial Markets* | 20-day EMA above a rising 50-day EMA (below a falling one for shorts), close beyond the 50-day; price touched the 20-day EMA in the last three sessions, then closed back the trend's way, within one ATR of it. Stop beyond the dip (1 to 3 ATR), target twice the risk, out after 10 sessions. |
| Volume breakout | Jack Schwager, *Market Wizards*; Murphy | Close beyond the 20-day high or low on at least 1.5 times the 20-day average volume, in the matching half of the bar. Stop about half an ATR back inside the range, target twice the risk, out after 10 sessions. |
| Quiet range squeeze | Sheldon Natenberg, *Option Volatility and Pricing*; Lawrence McMillan, *Options as a Strategic Investment* | 20-day range at most 4.5 ATRs wide, close in its middle 60% and a flat 20-day EMA. Buy a straddle unless options are already rich; exit on a close beyond one expected move or after 15 sessions. |
| Value area 80% rule | James Dalton, *Mind Over Markets* | Open outside the previous session's value area, then two half-hour closes in a row back inside it, by 13:15 IST. Trade towards the far edge of value, stop at the day's extreme so far, out by 15:15. Needs at least one unit of reward for one of risk. |

**The option trade.** Following Natenberg, Euan Sinclair (*Positional Option Trading*) and McMillan: at-the-money IV under 0.9 times the 20-day historical volatility is cheap, so a directional setup buys the call or put; over 1.25 times (or a high IV rank) is rich, so it sells a credit spread with the short strike beyond the stop; in between it buys a debit spread that sells at the target. The 80% rule buys the at-the-money option, since within a day only direction matters. Following Dan Passarelli (*Trading Options Greeks*) on time decay, bought options get the first expiry with 21 days or more left, sold spreads 7 days, and the 80% rule 2 days. Following Mark Douglas (*Trading in the Zone*) and Zerodha Varsity, size comes from the loss decided before the trade: the option trade is valued with the stock at its stop on the worst day of the holding period (the last day for a bought option, the first for a sold spread; for a straddle, no move at all), at today's IV, and lots are the most whose loss fits your risk per trade (1% of capital by default), whose premium or margin fits your capital, and whose full loss, should the stock gap straight through the stop, is no more than ten times that risk. A single stock option lot is large, so on a small account most setups are too big; the screen says so rather than shrinking the risk.

**Checks and ranking.** Nifty 50's daily trend and today's futures build-up are shown on every pick; a setup whose futures build-up is against it is dropped (untested, as for Star pick). A swing setup is skipped when the stock opens more than half an ATR from the signal close, as in the backtest. The book score (out of 100) adds how strongly the setup shows, Nifty's trend, the futures build-up, reward to risk and whether option prices are known, then subtracts what the rule lost per trade in the backtest (for example 23 points for a value-area long). Picks that fit your account come first.

**How the rules did.** `node backtest.js --books --save` downloads two years of daily candles and 60 days of 5-minute candles for Nifty 50 and every F&O stock from Yahoo and replays the rules: daily setups on completed bars, entered at the next open, the stop taken first when one bar touches both, 0.1% costs. R is the distance from entry to the stop. Results are for the stock, not the option trade, because past option prices are not freely available. On 212 F&O stocks, daily setups 23 April 2025 to 11 December 2026 (406 sessions), the 80% rule 16 October to 11 December 2026 (38 sessions):

| Setup | Trades | Won | Per trade after costs | Profit factor |
|---|---|---|---|---|
| Trend pullback | 8,902 | 42.1% | −0.06 R | 0.89 |
| Trend pullback, longs | 4,678 | 39.1% | −0.12 R | 0.78 |
| Trend pullback, shorts | 4,224 | 45.4% | +0.01 R | 1.03 |
| Volume breakout | 3,093 | 38.5% | −0.09 R | 0.85 |
| Value area 80% rule | 308 | 37.7% | −0.25 R | 0.59 |

Each rule lost money in both halves of its period; the best slice, pullback shorts, only broke even (+0.01 R). Variations tried on the first half (holding 5 or 20 sessions, targets of 1.5 or 3 R, stops of at least 1.5 or 2 ATR, a 2 times volume filter, a 50-day breakout) all lost money there too, so none was adopted. Taking only the setups with Nifty's trend did not help either. A further 956 signals were skipped because the stock opened too far from the signal.

The quiet range is the one finding that held: those stocks went on to close more than one expected move (from the 20-day historical volatility over 21 days) away within 15 sessions 55.8% of the time, against 50.5% for every stock on every day (54.6% against 49.4%, then 57.2% against 51.8%, in the two halves). That is why it buys a straddle and never sells one. Whether the straddle paid depends on what it cost, which this backtest could not see.

So treat Book picks as a way to follow the books' discipline (a stop before entry, a structure that suits option prices, time on the expiry, a size you can afford to lose), not as a signal that wins. SEBI's study of individual F&O traders found that 93% lost money from FY22 to FY24.

## Data sources and limits

- **NSE stocks and indices**: Upstox when you are logged in (real-time). Otherwise the Yahoo Finance chart API: free, but delayed (typically up to 15 minutes for NSE) and unofficial.
- **F&O stock list**: NSE's lot-size file, else Upstox's instruments file, else `universe.json` (see above).
- **Option chain**: Upstox when logged in, for indices and F&O stocks and any listed expiry. Otherwise nseindia.com, which frequently blocks automated requests; when it does, the chain says so and retries on the next refresh. Sensex options need Upstox.
- **Futures, positions and margin**: Upstox only.
- **Participant-wise open interest**: NSE's archive file, published each evening for the session just ended.
- **News**: headlines and links from the RSS feeds of Zerodha Pulse, the Economic Times (markets: stocks), Mint (markets) and a Google News search, checked by the server; only the headline, source, time and link are kept and shown. Readings come from word rules applied to the headline alone, and can be wrong. Exchange announcements and paid news services are not included.
- **IV history**: recorded by the server once a session, so IV rank for stocks needs about two weeks of the server running.
- Exchange holidays are not modelled.
- Without the server (for example, the hosted preview) the page runs on simulated data and labels it as such everywhere.

## Project layout

```
server.js            HTTP server, caching, refresh loop, bot scheduling
lib/providers.js     Yahoo and NSE fetchers
lib/upstox.js        Upstox login, candles, quotes, option chain, futures and tick stream
lib/flow.js          Order flow book: 5-minute candles for the F&O stocks, kept current from ticks
lib/bot.js           Alert detection and Telegram sender
lib/auth.js          PIN login: signed cookie, wrong-PIN limits, the PIN page
lib/backtest.js      Replays the Index picks and Stock picks rules on past candles (run with backtest.js), and
                     marks star picks
lib/backtest-books.js  Replays the Book picks rules on daily and 5-minute candles (backtest.js --books)
lib/news.js          News desk: feeds, matching headlines to stocks, news searches for big movers, the day's store
lib/desk.js          F&O desk on the server: chain recorder, IV history, option sweep, futures, NSE participants,
                     risk alerts, trade journal
public/index.html    The app
public/js/app.js     Screens and interaction
public/js/news.js    News screen: Index movers, Stocks in the news, Market headlines
public/js/star.js    Star pick screen: the stock picks the market backs, today's stars, the backtest panel
public/js/books.js   Book picks screen: setups from trading books, their option trades and sizes, the backtest panel
public/js/headlines.js  Word rules that read each headline as positive, negative or neutral
public/js/desk.js    Strategy builder, Volatility, OI & futures, Positions and Journal screens
public/js/ui.js      Shared DOM, number and date helpers
public/js/analytics.js  Indicators, scans, sentiment, picks, volume profile, order blocks, treemap layout, and
                     options maths (Black-Scholes, IV, strategies, gamma exposure, futures carry, journal stats)
public/js/charts.js  Canvas charts: candlesticks with order-block zones, session fan, gauge, sparklines, line, payoff
public/js/data.js    Live API client with simulated fallback
public/js/demo.js    Simulated market for offline use
public/universe.json Sectors and indices, with Nifty 50 and Bank Nifty weights
public/stock-names.json  Company names for matching headlines
public/backtest-stocks.json  The last stock backtest's summary, shown on Stock picks and Star pick
public/backtest-books.json   The last Book picks backtest's summary, shown on Book picks
test/                node --test suites (npm test)
render.yaml          Free hosting on Render with a PIN
.github/workflows/pages.yml  Publishes the demo to GitHub Pages
```

## Not included

This is a scanner, analysis desk and alert bot. It reads your positions but does not place orders. Adding execution means connecting a broker API with your own credentials and risk controls; do that only after paper-trading the signals.

Signals are mechanical filters for research, not investment advice.
