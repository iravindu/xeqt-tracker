# XEQT Tracker

A self-hosted dashboard for the **iShares Core Equity ETF Portfolio (XEQT.TO)**. It covers the fund's full price history since launch, performance analytics, a look-through to every one of the ~8,000 companies it owns, a scenario forecast, and news tagged by the holdings each headline mentions.

It runs locally with Python and uses only free data sources. No API keys are needed.

![Overview](docs/screenshots/overview.png)

---

## Contents

- [Quick start](#quick-start)
- [A tour of the app](#a-tour-of-the-app)
  - [Header](#header)
  - [Overview](#overview)
  - [Performance](#performance)
  - [Holdings](#holdings)
  - [Company details](#company-details)
  - [Forecast](#forecast)
  - [News](#news)
  - [Sources](#sources)
- [On your phone](#on-your-phone)
- [Light and dark mode](#light-and-dark-mode)
- [How it works](#how-it-works)
- [Configuration](#configuration)
- [Limitations](#limitations)

---

## Quick start

**Requirements:** Python 3.10 or newer, and an internet connection.

```bash
pip install -r requirements.txt
python -m uvicorn app.main:app --port 8000
```

On Windows you can double-click **`run.bat`** instead.

Then open **http://127.0.0.1:8000**. The first load takes a few seconds while the holdings file (about 8,000 rows) downloads. After that, responses come from the cache.

Every tab has its own link, so you can bookmark or share any of them:

| Link | Opens |
|---|---|
| `/` | Overview |
| `/#performance` | Performance |
| `/#holdings` | Holdings |
| `/#forecast` | Forecast |
| `/#news` | News |
| `/#company=AAPL` | The details panel for one company (any Yahoo Finance symbol) |

---

## A tour of the app

Each card has a gold number chip (01, 02, …), so you can find the card a section describes.

### Header

| Element | What it shows |
|---|---|
| **Logo** | Click it to return to the Overview from any tab. |
| **Tabs** | Overview · Performance · Holdings · Forecast · News. On phones these move to a bar at the bottom of the screen. |
| **XEQT.TO price** | The latest price and today's % change: green ▲ when up, red ▼ when down. |
| **Refresh** ⟳ | Pulls fresh prices, movers and news. The holdings file and benchmark histories stay cached, because they change at most once a day. |
| **Theme** ☾ | Switches between light and dark. Your choice is remembered. |
| **Clock** | Your local date and time, updated every second. |
| **TSX status** | **TSX open · closes in 2h 3m** or **TSX closed · opens in 13h 15m**. Hover over it for the exact time in Eastern. TSX hours are 9:30 a.m. to 4:00 p.m. Eastern on weekdays, with a 1:00 p.m. close on Christmas Eve. Exchange holidays (New Year's, Family Day, Good Friday, Victoria Day, Canada Day, Civic Holiday, Labour Day, Thanksgiving, Christmas and Boxing Day) are calculated from the exchange's rules, including moving a holiday that falls on a weekend to the observed weekday. |

---

### Overview

#### Price card (top left)

| Item | Meaning |
|---|---|
| **Price** | Last traded price in CAD. |
| **Change today** | Dollar and % change from the previous close. |
| **As of** | When that price was set, whether the market is open, and Yahoo's delay (usually 15 minutes). |
| **52-week range** | The lowest and highest prices of the last 52 weeks. The gold dot marks where today's price sits between them. |

#### Headline figures (top right)

| Figure | What it means | How it's calculated |
|---|---|---|
| **Net assets** | Total size of the fund. | Sum of the market values in iShares' holdings file. The subtitle shows that file's date. |
| **Management fee (MER)** | Yearly cost of owning the fund, taken from its assets. | Yahoo Finance's net expense ratio. |
| **Distribution yield** | Cash paid out per unit over the past year, as a % of the price. | Yahoo Finance's trailing 12-month yield. |
| **YTD total return** | Gain so far this calendar year, assuming distributions are reinvested. | Today's adjusted close ÷ last trading day of the previous year − 1. |
| **From all-time high** | How far the price sits below its highest-ever trade. | Current price ÷ highest intraday high ever − 1. The subtitle gives that high and its date. |
| **Since inception** | Total gain since the first trading day (Aug 2019), with distributions reinvested. | Last adjusted close ÷ first adjusted close − 1. The subtitle shows the yearly growth rate (CAGR) and the number of years. |
| **P/E · 3-yr beta** | **P/E**: price ÷ earnings, blended across the holdings. Higher means investors pay more per dollar of profit. **Beta**: how much XEQT has moved relative to the broad market over 3 years (1.0 = in step, 0.86 = about 14% less swing). | Both from Yahoo Finance. |
| **Companies owned** | How many individual companies you indirectly own. | Count of stock holdings with a non-zero value in the iShares look-through file, plus the number of iShares ETFs XEQT holds them through. |

#### 01 · Price history

The main chart, covering any period from 1 month back to the fund's launch.

| Control | What it does |
|---|---|
| **1M … 5Y, YTD, MAX** | Time window. Every percentage is measured from the last trading day before the window starts, so "1Y" covers a full year. |
| **Price** | The plain market price per unit. |
| **Growth of $10k** | What $10,000 invested at the start of the window would be worth on each day. |
| **% return** | Cumulative gain or loss since the start of the window. |
| **Reinvest distributions** | In Growth and % modes, uses the *adjusted* price, which assumes every distribution was reinvested. This is the true total return. Untick it to see price change only. |
| **50/200-day avg** | Overlays the simple moving averages of the last 50 and 200 closing prices (Price mode only). The price crossing these averages is a common trend signal. |
| **Log scale** | Draws equal percentage moves as equal heights, which makes long histories easier to compare. |
| **Compare** | Overlay up to 4 funds: VEQT, ZEQT, XGRO, XBAL, XIC, XUS and XEF. Comparisons always use total return and switch the chart to % return, so every line starts at 0% on the same day. Each fund keeps its colour while selected. |

Hover over the chart, or tap it on a phone, to see a crosshair with exact values. Below the chart, five figures cover the visible window:

| Figure | Meaning |
|---|---|
| **Price change** | Price at the end ÷ price at the start − 1, with both prices shown. |
| **Total return** | The same with distributions reinvested. For windows of a year or more, also given per year. |
| **Range high / Range low** | Highest and lowest intraday prices in the window, with dates. |
| **Worst drop** | The largest peak-to-trough fall inside the window (maximum drawdown). |

#### 02 · What moved XEQT last session

Explains why XEQT went up or down in the most recent trading session.

- **By underlying fund:** each of XEQT's ETFs (XTOT, XIC, XEF, ITOT, XEC) with its move that day and its **contribution in basis points** (100 bps = 1%).
  **Contribution = the fund's weight in XEQT × its move that day.** For example, a fund at 25% weight that rose 1% contributed about +25 bps. **Estimated total** adds them up.
- **Biggest lifts / Biggest drags:** the six holdings among XEQT's 40 largest that added or subtracted the most, using the same calculation at the company level. Click a company to open its details.

Moves are measured in each stock's own currency, so currency swings aren't included. That's why the total is labelled an estimate.

#### 03 · My position

Enter what you own and the tracker shows what it means for you. This is stored only in your browser and is never sent anywhere.

| Field | Notes |
|---|---|
| **Units held** | Number of XEQT units. Changing it recalculates *Total paid* at the same average cost. |
| **Total paid** | Total cost, as most brokerages report it ("book cost"). Changing it recalculates *Avg cost / unit*. |
| **Avg cost / unit** | Changing it recalculates *Total paid*. |

| Output | Calculation |
|---|---|
| **Market value** | Units × current price. |
| **Today** | Units × today's price change per unit. |
| **Unrealized gain** | Market value − total paid, in dollars and %. |
| **Est. distributions / yr** | Market value × distribution yield. |
| **Your money, look-through** | Your dollars in each of XEQT's five largest companies (market value × company weight). Click one to open its details. |

Once you've entered a position, the Holdings table and Forecast table also show your own dollar figures.

#### 04 · Asset allocation

How XEQT splits its money among its underlying ETFs, from iShares' holdings file. The stacked bar and the list show each ETF's weight, plus cash. The line below shows the four largest countries after looking through to individual companies.

#### 05 · Latest on XEQT

The six newest XEQT headlines. **All news →** opens the News tab.

---

### Performance

![Performance](docs/screenshots/performance.png)

All figures on this tab use **total return** (distributions reinvested) unless the label says *price only*.

#### Summary figures

| Figure | Meaning | Formula |
|---|---|---|
| **Total return** | Gain since the first trading day. | Last ÷ first adjusted close − 1 |
| **Annualized (CAGR)** | The steady yearly rate that would give the same total. | (1 + total return)^(1 / years) − 1 |
| **Volatility** | How bumpy the ride is. Roughly, in a typical year the return lands within ± this amount of its average about two-thirds of the time. | Standard deviation of daily returns × √252 |
| **Return per unit of risk** | Return earned per unit of volatility. Higher is better. | CAGR ÷ volatility |
| **Max drawdown** | The worst fall from a peak to the low that followed, with the peak date, the low date and the date it recovered to the old high. | min(adjusted price ÷ running peak − 1) |
| **Best day / Worst day** | The largest one-day gain and loss, with dates. | Daily % change of the adjusted close |
| **Up days** | Share of trading days that closed higher. | Up days ÷ all trading days |

#### 06 · Calendar-year returns
Each year's return, with two bars per year: **total return** (blue) and **price only** (gold). The gap between them is roughly what that year's distributions added. Years marked `*` are partial: the launch year, and the current year to date.

#### 07 · Drawdown from peak
For every day, how far XEQT's total-return value sat below its previous high. The deep dips are the market's big sell-offs. The label shows today's distance from the peak.

#### 08 · Monthly returns
A heat map with one row per year and one column per month, showing each month's total return. **Blue = gain, red = loss.** Stronger colour means a bigger move, maxing out at ±8%. The **Year** column is that calendar year's total return.

#### 09 · Rolling 1-year return
For every day, the return over the previous 252 trading days (one year), as if you'd bought exactly a year earlier. The shading is green above 0 and red below. The note underneath says what share of 1-year holding periods lost money, and gives the best and worst.

#### 10 · Distributions
Cash paid per unit at each payment, as bars. The note lists the total paid per unit in each calendar year.

#### 11 · Distribution history
Every payment, newest first:

| Column | Meaning |
|---|---|
| **Ex-date** | You must own units before this date to receive the payment. |
| **Amount** | Cash per unit, in CAD. |
| **Price on ex-date** | XEQT's closing price that day. |
| **Payment yield** | Amount ÷ price: that single payment as a % of the price. |

---

### Holdings

![Holdings](docs/screenshots/holdings.png)

XEQT doesn't hold stocks directly. It holds five iShares ETFs, which hold the stocks. The iShares holdings file includes the full **look-through**, so everything here is at the level of individual companies.

#### Concentration figures

| Figure | Meaning |
|---|---|
| **Companies** | Number of companies owned, and in how many countries. |
| **Top 10 weight** | Share of the fund in its 10 largest companies. |
| **Top 100 weight** | Share in the 100 largest. The subtitle gives the top 25. |
| **Effective holdings** | How many *equally weighted* companies would give the same diversification. Calculated as 1 ÷ Σ(weight²), the inverse of the Herfindahl–Hirschman Index. 8,000 companies but ~190 "effective" means a few large holdings dominate. |

#### 12 · Underlying funds
Each ETF XEQT owns, with its **exposure** (what market it covers), its **weight in XEQT**, its **last-session** move, its **1M / 3M / YTD / 1Y / 3Y total returns**, and a **6-month sparkline**: green if it's up over the period, red if down. This shows which sleeve is driving XEQT. A "—" means the fund is too new to have that period of history.

#### 13 · Sectors · 14 · Countries · 15 · Currencies
How the fund breaks down once every company is counted:

- **Sectors:** the industry group of each company (GICS sectors such as Financials and Information Technology).
- **Countries:** where each company is based. The 14 largest are shown, with the rest grouped as *Other*.
- **Currencies:** the currency each stock trades in. This is your currency exposure, since XEQT doesn't hedge it.

Clicking a sector or country filters the company table below to just those holdings.

#### 16 · Every company XEQT owns
A searchable, sortable table of every holding, 50 per page.

| Column | Meaning |
|---|---|
| **#** | Rank by weight. |
| **Company / Ticker** | Name and local ticker. Click a row to open its details. |
| **Sector / Country** | As above. |
| **Weight** | Share of XEQT held in this company. The bar is relative to the largest holding. |
| **XEQT holds** | Total CAD value of this company inside XEQT. |
| **Per $10k / Your share** | Dollars of this company per $10,000 of XEQT. Once you enter a position, it becomes your actual dollars. |

Use the search box (name or ticker) and the sector and country filters. The count above the table shows how many companies match and what share of XEQT they make up. Click any column header to sort.

#### 17 · Holdings changes
Each time iShares publishes a new holdings file, the tracker saves a copy of it. Once there are two, this card lists the **biggest weight changes**, the **companies added** and the **companies removed** between them. Until then it explains that the history is still building.

---

### Company details

![Company details](docs/screenshots/company-drawer.png)

Click any company, or a headline's company tag, to open this panel. Close it with ✕, Esc, or a click outside it.

| Section | Contents |
|---|---|
| **Price** | Last price in the stock's own currency, today's change, 1-year return, and sector, industry and country. |
| **1-year chart** | Daily closing prices with a hover crosshair. |
| **Inside XEQT** | **Weight**: share of XEQT. **Rank**: position among all holdings. **XEQT holds**: CAD value inside the fund. **Per $10k / Your share**: your dollar exposure. **Shares held**: number of shares across XEQT's ETFs. **Sector weight**: this company's share of its sector within XEQT. |
| **Key figures** | **Market cap**: total value of the company. **P/E (trailing)**: price ÷ the last 12 months' earnings. **P/E (forward)**: price ÷ analysts' expected earnings for the next 12 months. **Price / book**: price ÷ accounting net worth per share. **Dividend yield**: yearly dividends ÷ price. **Beta**: sensitivity to market moves. **52-wk range**: the year's low and high. **Profit margin**: net income ÷ revenue. **Revenue growth**: year-over-year growth in quarterly revenue. **Return on equity**: net income ÷ shareholders' equity. **Analysts**: the consensus rating and how many analysts. **Mean target**: analysts' average 12-month price target. |
| **About** | The company's business description, with a link to its website. |
| **Recent news** | Headlines about the company from the last 14 days. |

---

### Forecast

![Forecast](docs/screenshots/forecast.png)

> **This is a range of plausible outcomes, not a prediction.** The tab repeats this in its own "How this forecast works" card.

#### 19 · Price forecast

| Control | What it does |
|---|---|
| **Expected return** | The assumed long-run **total** return per year. **Conservative 5%**, **Long-run 7%** (default, a typical planning figure for a globally diversified stock portfolio), or **XEQT history** (its actual yearly growth rate since launch, likely optimistic). You can also type any value under **Custom**. |
| **Volatility** | Defaults to XEQT's measured annual volatility. Raise it to model a rougher market. |
| **Chart horizon** | How far ahead the chart reaches: 3M, 6M, 1Y, 2Y, 3Y or 5Y. The chart also shows the same length of actual history. |

The **fan chart** continues from the actual price (grey) into three paths:

| Line | Meaning |
|---|---|
| **Bullish** (green, dashed) | 90th percentile: a 1-in-10 chance of ending higher than this. |
| **Base** (blue) | Median: equal chances of ending above or below. |
| **Bearish** (red, dashed) | 10th percentile: a 1-in-10 chance of ending lower than this. |
| **Darker band** | The middle 50% of outcomes (25th–75th percentile). |

#### 20 · Scenarios by horizon
The table covers **3, 6, 12, 24, 36 and 60 months**:

| Column | Meaning |
|---|---|
| **Target date** | Today plus the horizon. |
| **Bearish / Base / Bullish** | Projected unit price, its % change from today, and your position's value if you've entered one. |
| **Chance below today** | Probability the price ends the horizon lower than it is now. It shrinks as the horizon lengthens. |
| **$10k with distributions · base** | What $10,000 grows to in the base case with distributions reinvested. |

#### The model
Prices follow a **lognormal random walk**, the standard textbook model for stock prices:

```
price(t) = P₀ · exp( m·t + z·σ·√t )

P₀ = today's price          t = years ahead
σ  = volatility             z = −1.2816 (bearish), 0 (base), +1.2816 (bullish)
m  = ln( (1 + expected total return) / (1 + distribution yield) )
     — distributions are paid out of the price, so they're removed from its drift

Chance below today = Φ( −m·t / (σ·√t) ),  where Φ is the standard normal CDF
```

**What it misses:** real markets crash more often than this model expects (XEQT fell about 30% in five weeks in 2020). Volatility comes in clusters, and valuations, interest rates and currency moves all matter. Treat the bearish line as "a bad but ordinary stretch", not a worst case.

---

### News

![News](docs/screenshots/news.png)

#### 18 · News affecting XEQT

| Topic | What it searches |
|---|---|
| **XEQT** | XEQT, "iShares Core Equity ETF Portfolio" and all-in-one ETFs, over the last 90 days. |
| **Top holdings** | XEQT's eight largest companies, over the last 7 days. |
| **Canada & TSX** | The TSX, the Bank of Canada and the Canadian dollar, over the last 7 days. |
| **Global markets** | Stock markets, the Federal Reserve, the S&P 500 and MSCI, over the last 7 days. |

Each headline shows its **source** and **age**. The tracker scans every headline for XEQT's 150 largest companies (including the names the press uses, such as *Google* for Alphabet and *RBC* for Royal Bank) and adds:

- **Company tags** (e.g. `NVDA 2.58%`): each holding the headline names, with its weight in XEQT. Click a tag to open that company.
- **Gold exposure chip** (e.g. `2.58% of XEQT`): the combined weight of the named holdings, a quick read on how much of your fund the story touches.

**Only headlines naming a holding** hides everything without a tag. Headlines older than **90 days** are always dropped, and feeds refresh every 15 minutes.

---

### Sources

A card at the bottom of every page links to each data source and says what it's used for: Yahoo Finance, the iShares XEQT fund page, the iShares holdings file, Google News, and the yfinance and Chart.js libraries.

---

## On your phone

![Mobile](docs/screenshots/mobile.png)

Below 720px wide the layout becomes phone-first. The desktop layout is unchanged.

- The tabs become an **iOS-style bottom tab bar** with icons, clear of the iPhone home indicator.
- The header becomes two compact rows: logo and buttons, then price and the market clock.
- Headline figures sit in two columns, and charts are shorter.
- Tables drop secondary columns and wrap long names. The 13-column monthly heat map scrolls sideways.
- Rows of buttons (time ranges, comparisons, presets, news topics) scroll sideways instead of wrapping.
- Text fields use 16px text, so iOS doesn't zoom in when you tap one.
- **Add to Home Screen** in Safari gives a full-screen app named **XEQT** with its own icon.

To open it on your phone, the server must accept connections from other devices. On your home Wi-Fi:

```bash
python -m uvicorn app.main:app --host 0.0.0.0 --port 8000
# then on the phone: http://<your-computer's-LAN-IP>:8000
```

To reach it away from home, a private network tool such as [Tailscale](https://tailscale.com) (free for personal use) works well without exposing the app to the internet. The app has **no login**, so don't publish it on a public URL.

---

## Light and dark mode

![Light mode](docs/screenshots/overview-light.png)

The app follows your system setting until you press the theme button, after which your choice is remembered. Chart colours are separate light and dark sets, each checked for colour-blind safety and contrast. Gains and losses always come with ▲/▼ arrows or +/− signs as well as colour, so the meaning never relies on colour alone.

---

## How it works

```
Browser (static/)                       FastAPI server (app/)                    Free data sources
────────────────                        ─────────────────────                    ─────────────────
index.html · app.css · app.js  ──JSON──▶  main.py   routes /api/*        ──────▶  Yahoo Finance (yfinance)
Chart.js charts                           data.py   fetch + analytics             iShares holdings CSV
                                          cache.py  memory + disk cache           Google News RSS
```

### API

| Endpoint | Returns | Cached for |
|---|---|---|
| `GET /api/summary` | Quote and fund facts | 5 min |
| `GET /api/history` | Full daily history, statistics, yearly and monthly returns, drawdowns, distributions | 15 min |
| `GET /api/compare?symbols=VEQT.TO,…` | Total-return history of comparison funds | 1 h |
| `GET /api/holdings` | Underlying funds, every company, breakdowns, concentration | 12 h |
| `GET /api/holdings/changes` | Changes between the two latest saved holdings files | — |
| `GET /api/movers` | Last-session moves and contributions | 10 min |
| `GET /api/funds` | Trailing returns of the underlying ETFs | 1 h |
| `GET /api/news?topic=xeqt\|holdings\|canada\|global` | Headlines with holding tags | 15 min |
| `GET /api/company/{symbol}` | Company profile, 1-year chart, news | 1 h |
| `GET /api/benchmarks` | Comparison funds offered in the UI | — |
| `POST /api/refresh` | Clears the price and news caches | — |

The cache lives in memory and in `data/cache/`, so restarts are fast. If a source fails, the last good copy is served. Holdings snapshots are kept in `data/snapshots/`.

### Project structure

```
app/
  main.py        FastAPI routes
  data.py        data fetching and all calculations
  cache.py       memory + disk cache with stale fallback
static/
  index.html     page layout
  app.css        design system, plus the phone layout (≤720px)
  app.js         charts, tables, forecast model, market clock
  apple-touch-icon.png
docs/screenshots/
requirements.txt
run.bat          Windows launcher
```

---

## Configuration

| Setting | Where | Default |
|---|---|---|
| News age limit | `NEWS_MAX_AGE_DAYS` in `app/data.py` | 90 days |
| Comparison funds | `BENCHMARKS` in `app/data.py` | VEQT, ZEQT, XGRO, XBAL, XIC, XUS, XEF |
| News topics and searches | `NEWS_TOPICS` in `app/data.py` | see [News](#news) |
| Company name aliases for news tags | `_ALIASES` in `app/data.py` | Google→Alphabet, RBC, CIBC, TSMC, … |
| Cache durations | the `cached(…, ttl, …)` calls in `app/data.py` | see [API](#api) |
| Forecast presets | `fcPresets` in `static/app.js` | 5% / 7% / history |

---

## Limitations

- **Prices are delayed** about 15 minutes (Yahoo Finance).
- **"What moved" is an estimate:** it uses each stock's local-currency move and ignores currency swings.
- **Company details depend on ticker mapping.** iShares tickers are converted to Yahoo symbols for about 45 exchanges. Major markets work, but some small foreign listings may show no quote.
- **The market clock** uses the TSX's standard schedule and rules, so an unusual one-off closure wouldn't be reflected.
- **The forecast** is a statistical range based on your assumptions, not a prediction.
- Data from Yahoo Finance and iShares is for personal use. Check their terms before redistributing it.

**This is not investment advice.**

---

## Credits

The design language (brand blue `#0053A6` and gold `#ffc412`, Plus Jakarta Sans with JetBrains Mono, flat bordered cards with numbered gold chips, and the "reduction bars" mark) comes from the simplifyX brand board.

Built with [FastAPI](https://fastapi.tiangolo.com), [yfinance](https://github.com/ranaroussi/yfinance), [pandas](https://pandas.pydata.org), [feedparser](https://github.com/kurtmckee/feedparser) and [Chart.js](https://www.chartjs.org).
