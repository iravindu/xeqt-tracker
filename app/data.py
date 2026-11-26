"""Data fetching and number-crunching for the XEQT tracker.

Sources:
  * Yahoo Finance (via yfinance) — prices, distributions, fund facts, company quotes
  * iShares / BlackRock Canada — official holdings file, including the full
    look-through to every company XEQT owns through its underlying ETFs
  * Google News RSS — headlines
"""
from __future__ import annotations

import csv
import io
import json
import math
import re
import time
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path
from urllib.parse import quote_plus

import feedparser
import numpy as np
import pandas as pd
import requests
import yfinance as yf

from .cache import cached

SYMBOL = "XEQT.TO"
HOLDINGS_URL = (
    "https://www.blackrock.com/ca/investors/en/products/309480/"
    "ishares-core-equity-etf-portfolio/1464253357814.ajax"
    "?fileType=csv&fileName=XEQT_holdings&dataType=fund"
)
UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) xeqt-tracker/1.0"}
SNAPSHOT_DIR = Path(__file__).resolve().parent.parent / "data" / "snapshots"
SNAPSHOT_DIR.mkdir(parents=True, exist_ok=True)

# Comparison funds offered in the UI. All trade in CAD on the TSX, so growth
# curves are apples to apples.
BENCHMARKS = {
    "VEQT.TO": "Vanguard All-Equity (VEQT)",
    "ZEQT.TO": "BMO All-Equity (ZEQT)",
    "XGRO.TO": "iShares Growth 80/20 (XGRO)",
    "XBAL.TO": "iShares Balanced 60/40 (XBAL)",
    "XIC.TO": "S&P/TSX Composite (XIC)",
    "XUS.TO": "S&P 500 in CAD (XUS)",
    "XEF.TO": "Developed ex-NA (XEF)",
}

# Underlying fund ticker in the iShares file -> Yahoo symbol and plain label.
UNDERLYING = {
    "XTOT": ("XTOT.TO", "U.S. total market (CAD-listed)"),
    "ITOT": ("ITOT", "U.S. total market (USD-listed)"),
    "XUS": ("XUS.TO", "S&P 500"),
    "XIC": ("XIC.TO", "Canada"),
    "XEF": ("XEF.TO", "Developed international"),
    "XEC": ("XEC.TO", "Emerging markets"),
}

# iShares exchange name -> Yahoo Finance symbol suffix.
EXCHANGE_SUFFIX = {
    "NASDAQ": "",
    "New York Stock Exchange Inc.": "",
    "NYSE Arca": "",
    "Nyse Mkt Llc": "",
    "Cboe BZX formerly known as BATS": "",
    "Toronto Stock Exchange": ".TO",
    "Tokyo Stock Exchange": ".T",
    "London Stock Exchange": ".L",
    "SIX Swiss Exchange": ".SW",
    "Nyse Euronext - Euronext Paris": ".PA",
    "Xetra": ".DE",
    "Asx - All Markets": ".AX",
    "Taiwan Stock Exchange": ".TW",
    "Gretai Securities Market": ".TWO",
    "Hong Kong Exchanges And Clearing Ltd": ".HK",
    "Euronext Amsterdam": ".AS",
    "Bolsa De Madrid": ".MC",
    "Nasdaq Omx Nordic": ".ST",
    "Korea Exchange (Stock Market)": ".KS",
    "Korea Exchange (Kosdaq)": ".KQ",
    "National Stock Exchange Of India": ".NS",
    "Borsa Italiana": ".MI",
    "Omx Nordic Exchange Copenhagen A/S": ".CO",
    "Singapore Exchange": ".SI",
    "Nyse Euronext - Euronext Brussels": ".BR",
    "Tel Aviv Stock Exchange": ".TA",
    "Nasdaq Omx Helsinki Ltd.": ".HE",
    "Oslo Bors Asa": ".OL",
    "Johannesburg Stock Exchange": ".JO",
    "XBSP": ".SA",
    "Saudi Stock Exchange": ".SR",
    "Shanghai Stock Exchange": ".SS",
    "Shenzhen Stock Exchange": ".SZ",
    "Wiener Boerse Ag": ".VI",
    "Irish Stock Exchange - All Market": ".IR",
    "Bolsa Mexicana De Valores": ".MX",
    "Warsaw Stock Exchange/Equities/Main Market": ".WA",
    "Stock Exchange Of Thailand": ".BK",
    "Bursa Malaysia": ".KL",
    "Nyse Euronext - Euronext Lisbon": ".LS",
    "New Zealand Exchange Ltd": ".NZ",
    "Athens Exchange S.A. Cash Market": ".AT",
    "Kuwait Stock Exchange": ".KW",
    "Indonesia Stock Exchange": ".JK",
    "Philippine Stock Exchange Inc.": ".PS",
    "Santiago Stock Exchange": ".SN",
}


# ---------------------------------------------------------------- helpers

def _f(x) -> float | None:
    """Float or None (JSON has no NaN)."""
    try:
        v = float(x)
    except (TypeError, ValueError):
        return None
    return None if math.isnan(v) or math.isinf(v) else v


def _num(s: str) -> float:
    s = (s or "").replace(",", "").strip()
    try:
        return float(s)
    except ValueError:
        return 0.0


def yahoo_symbol(ticker: str, exchange: str) -> str | None:
    suffix = EXCHANGE_SUFFIX.get(exchange)
    if suffix is None or not ticker:
        return None
    t = ticker.strip().rstrip(".")
    if suffix == ".HK" and t.isdigit():
        t = t.zfill(4)
    if suffix == ".BK":
        t = re.sub(r"\.R$", "", t)
    if suffix == ".L":
        t = t.replace(".", "-")
    t = t.replace(" ", "-").replace("/", "-")
    if suffix == "":
        t = t.replace(".", "-")
    return t + suffix


_NAME_NOISE = re.compile(
    r"\b(INC|CORP|CORPORATION|LTD|PLC|AG|SA|NV|SE|CO|COM|CLASS [A-Z]|CL [A-Z]|"
    r"HOLDINGS?|GROUP|THE|LIMITED|N\.V\.|S\.A\.|ASA|AB|A/S|OYJ|SPA|REIT|TRUST|UNITS?|"
    r"ORD|ADR|GDR|REG|NON[- ]VOTING|SUB[- ]VOTING|SUBORDINATE|VOTING|COMMON|SHARES|SHS|PREF|BEARER)\b\.?",
    re.I,
)


def clean_name(name: str) -> str:
    """'ALPHABET INC CLASS A' -> 'Alphabet'. Used for display and news matching."""
    n = _NAME_NOISE.sub(" ", name or "")
    n = re.sub(r"[^\w&' .-]", " ", n)
    n = re.sub(r"\s+", " ", n).strip(" .-&")
    return n.title() if n.isupper() else n


# ---------------------------------------------------------------- prices

def _history_df(symbol: str) -> pd.DataFrame:
    df = yf.Ticker(symbol).history(period="max", auto_adjust=False, actions=True)
    if df.empty:
        raise RuntimeError(f"No price history for {symbol}")
    df.index = pd.to_datetime(df.index).tz_localize(None).normalize()
    return df


def _series_payload(df: pd.DataFrame) -> dict:
    return {
        "dates": [d.strftime("%Y-%m-%d") for d in df.index],
        "close": [_f(round(v, 4)) for v in df["Close"]],
        "adj": [_f(round(v, 4)) for v in df["Adj Close"]],
        "high": [_f(round(v, 4)) for v in df["High"]],
        "low": [_f(round(v, 4)) for v in df["Low"]],
        "volume": [int(v) if _f(v) is not None else 0 for v in df["Volume"]],
    }


def _drawdown(s: pd.Series) -> pd.Series:
    return s / s.cummax() - 1


def _stats(adj: pd.Series) -> dict:
    r = adj.pct_change().dropna()
    years = (adj.index[-1] - adj.index[0]).days / 365.25
    total = adj.iloc[-1] / adj.iloc[0] - 1
    cagr = (1 + total) ** (1 / years) - 1 if years > 0 else None
    vol = r.std() * math.sqrt(252)
    dd = _drawdown(adj)
    trough = dd.idxmin()
    peak = adj.loc[:trough].idxmax()
    rec = adj.loc[trough:]
    recovered = rec[rec >= adj.loc[peak]]
    return {
        "start": adj.index[0].strftime("%Y-%m-%d"),
        "years": round(years, 2),
        "total_return": _f(total),
        "cagr": _f(cagr),
        "volatility": _f(vol),
        "return_per_risk": _f(cagr / vol) if cagr is not None and vol else None,
        "max_drawdown": _f(dd.min()),
        "max_dd_peak": peak.strftime("%Y-%m-%d"),
        "max_dd_trough": trough.strftime("%Y-%m-%d"),
        "max_dd_recovered": recovered.index[0].strftime("%Y-%m-%d") if len(recovered) else None,
        "current_drawdown": _f(dd.iloc[-1]),
        "best_day": {"date": r.idxmax().strftime("%Y-%m-%d"), "ret": _f(r.max())},
        "worst_day": {"date": r.idxmin().strftime("%Y-%m-%d"), "ret": _f(r.min())},
        "pct_up_days": _f((r > 0).mean()),
        "trading_days": int(len(r)),
    }


def history() -> dict:
    def build():
        df = _history_df(SYMBOL)
        adj = df["Adj Close"]
        close = df["Close"]

        # Annual returns: price-only and total (distributions reinvested).
        yearly = []
        for year, g in df.groupby(df.index.year):
            prev = df[df.index.year < year]
            base_adj = prev["Adj Close"].iloc[-1] if len(prev) else g["Adj Close"].iloc[0]
            base_px = prev["Close"].iloc[-1] if len(prev) else g["Close"].iloc[0]
            yearly.append({
                "year": int(year),
                "total": _f(g["Adj Close"].iloc[-1] / base_adj - 1),
                "price": _f(g["Close"].iloc[-1] / base_px - 1),
                "partial": bool(len(prev) == 0 or year == df.index[-1].year),
            })

        monthly_adj = adj.resample("ME").last()
        mret = monthly_adj.pct_change()
        mret.iloc[0] = monthly_adj.iloc[0] / adj.iloc[0] - 1
        monthly = [
            {"y": d.year, "m": d.month, "ret": _f(v)} for d, v in mret.items() if _f(v) is not None
        ]

        dd = _drawdown(adj)
        roll = adj / adj.shift(252) - 1

        divs = df.loc[df["Dividends"] > 0, ["Dividends", "Close"]]
        distributions = [
            {"date": d.strftime("%Y-%m-%d"), "amount": _f(row["Dividends"]), "price": _f(row["Close"])}
            for d, row in divs.iterrows()
        ]
        div_years = {}
        for d in distributions:
            div_years.setdefault(d["date"][:4], 0.0)
            div_years[d["date"][:4]] += d["amount"]

        payload = _series_payload(df)
        payload.update({
            "drawdown": [_f(round(v, 5)) for v in dd],
            "rolling_1y": [_f(round(v, 5)) if _f(v) is not None else None for v in roll],
            "stats": _stats(adj),
            "price_stats": {
                "total_return": _f(close.iloc[-1] / close.iloc[0] - 1),
                "all_time_high": _f(df["High"].max()),
                "all_time_high_date": df["High"].idxmax().strftime("%Y-%m-%d"),
                "all_time_low": _f(df["Low"].min()),
                "all_time_low_date": df["Low"].idxmin().strftime("%Y-%m-%d"),
            },
            "yearly": yearly,
            "monthly": monthly,
            "distributions": distributions,
            "distributions_by_year": [{"year": int(y), "amount": _f(a)} for y, a in sorted(div_years.items())],
        })
        return payload

    return cached("history_" + SYMBOL, 15 * 60, build)


def compare(symbols: list[str]) -> dict:
    out = {}
    for s in symbols:
        if s not in BENCHMARKS:
            continue

        def build(s=s):
            df = _history_df(s)
            return {
                "name": BENCHMARKS[s],
                "dates": [d.strftime("%Y-%m-%d") for d in df.index],
                "adj": [_f(round(v, 4)) for v in df["Adj Close"]],
            }

        try:
            out[s] = cached("cmp_" + s, 60 * 60, build)
        except Exception as e:  # one bad benchmark shouldn't sink the others
            out[s] = {"error": str(e)}
    return out


def summary() -> dict:
    def build():
        t = yf.Ticker(SYMBOL)
        info = t.info or {}
        keys = [
            "longName", "currency", "regularMarketPrice", "regularMarketChange",
            "regularMarketChangePercent", "regularMarketPreviousClose", "regularMarketOpen",
            "regularMarketDayLow", "regularMarketDayHigh", "regularMarketVolume",
            "averageDailyVolume3Month", "fiftyTwoWeekLow", "fiftyTwoWeekHigh",
            "fiftyDayAverage", "twoHundredDayAverage", "netAssets", "netExpenseRatio",
            "yield", "trailingPE", "beta3Year", "ytdReturn", "threeYearAverageReturn",
            "fiveYearAverageReturn", "navPrice", "bid", "ask", "fundInceptionDate",
            "fundFamily", "exchangeDataDelayedBy", "regularMarketTime", "marketState",
        ]
        out = {k: info.get(k) for k in keys}
        out["symbol"] = SYMBOL
        return out

    return cached("summary_" + SYMBOL, 5 * 60, build)


# ---------------------------------------------------------------- holdings

def _parse_section(lines: list[str]) -> list[dict]:
    reader = csv.reader(lines)
    hdr = next(reader)
    return [dict(zip(hdr, r)) for r in reader if len(r) == len(hdr)]


def _save_snapshot(as_of: str, companies: list[dict]) -> None:
    try:
        day = datetime.strptime(as_of, "%b %d, %Y").strftime("%Y-%m-%d")
    except ValueError:
        return
    p = SNAPSHOT_DIR / f"{day}.json"
    if not p.exists():
        p.write_text(json.dumps({c["key"]: [c["name"], c["weight"]] for c in companies}), encoding="utf-8")


def holdings() -> dict:
    def build():
        r = requests.get(HOLDINGS_URL, headers=UA, timeout=60)
        r.raise_for_status()
        text = r.content.decode("utf-8-sig")
        lines = text.splitlines()

        starts = [i for i, ln in enumerate(lines) if ln.startswith("Fund Holdings as of")]
        as_of = lines[starts[0]].split(",", 1)[1].strip().strip('"')

        def section(i):
            end = starts[i + 1] if i + 1 < len(starts) else len(lines)
            body = [ln for ln in lines[starts[i] + 1:end] if ln.strip()]
            return _parse_section(body)

        funds_raw = section(0)
        look_raw = section(1) if len(starts) > 1 else []

        fund_total = sum(_num(f["Market Value"]) for f in funds_raw)
        funds = []
        for f in funds_raw:
            mv = _num(f["Market Value"])
            sym, label = UNDERLYING.get(f["Ticker"], (None, f["Name"].title()))
            funds.append({
                "ticker": f["Ticker"],
                "name": f["Name"].title(),
                "label": label if f["Asset Class"] == "Equity" else "Cash",
                "yahoo": sym,
                "asset_class": f["Asset Class"],
                "market_value": mv,
                "weight": mv / fund_total * 100 if fund_total else _num(f["Weight (%)"]),
                "price": _num(f["Price"]),
                "currency": f["Market Currency"],
            })

        look_total = sum(_num(h["Market Value"]) for h in look_raw)
        companies, other = [], []
        for h in look_raw:
            mv = _num(h["Market Value"])
            if mv == 0:
                continue
            rec = {
                "ticker": h["Ticker"],
                "name": h["Name"],
                "display": clean_name(h["Name"]),
                "sector": h["Sector"],
                "asset_class": h["Asset Class"],
                "country": h["Location"],
                "exchange": h["Exchange"],
                "currency": h["Market Currency"],
                "market_value": mv,
                "weight": mv / look_total * 100,
                "shares": _num(h["Shares"]),
                "price": _num(h["Price"]),
            }
            if h["Asset Class"] == "Equity":
                rec["yahoo"] = yahoo_symbol(h["Ticker"], h["Exchange"])
                rec["key"] = f'{h["Ticker"]}|{h["Exchange"]}'
                companies.append(rec)
            else:
                other.append(rec)
        companies.sort(key=lambda c: -c["weight"])
        for i, c in enumerate(companies, 1):
            c["rank"] = i

        def breakdown(field):
            agg: dict[str, float] = {}
            for c in companies:
                agg[c[field]] = agg.get(c[field], 0) + c["weight"]
            return sorted(({"name": k, "weight": v} for k, v in agg.items()), key=lambda x: -x["weight"])

        weights = np.array([c["weight"] for c in companies])
        hhi = float(((weights / weights.sum()) ** 2).sum()) if len(weights) else 0
        _save_snapshot(as_of, companies)

        return {
            "as_of": as_of,
            "net_assets": fund_total,
            "funds": funds,
            "companies": companies,
            "other": other,
            "count": len(companies),
            "sectors": breakdown("sector"),
            "countries": breakdown("country"),
            "currencies": breakdown("currency"),
            "concentration": {
                "top10": float(weights[:10].sum()),
                "top25": float(weights[:25].sum()),
                "top100": float(weights[:100].sum()),
                "effective_n": round(1 / hhi) if hhi else None,
                "cash_other": float(sum(o["weight"] for o in other)),
            },
        }

    return cached("holdings_xeqt", 12 * 60 * 60, build)


def holdings_changes() -> dict:
    """Weight changes between the two most recent saved snapshots of the holdings file."""
    snaps = sorted(SNAPSHOT_DIR.glob("*.json"))
    if len(snaps) < 2:
        return {"available": False, "snapshots": [s.stem for s in snaps]}
    old = json.loads(snaps[-2].read_text(encoding="utf-8"))
    new = json.loads(snaps[-1].read_text(encoding="utf-8"))
    rows = []
    for k in set(old) | set(new):
        o = old.get(k, [None, 0])[1]
        n = new.get(k, [None, 0])[1]
        name = (new.get(k) or old.get(k))[0]
        rows.append({"key": k, "name": clean_name(name), "old": o, "new": n, "delta": n - o})
    rows.sort(key=lambda r: -abs(r["delta"]))
    return {
        "available": True,
        "from": snaps[-2].stem,
        "to": snaps[-1].stem,
        "added": [r for r in rows if r["old"] == 0][:15],
        "removed": [r for r in rows if r["new"] == 0][:15],
        "moves": [r for r in rows if r["old"] and r["new"]][:20],
        "snapshots": [s.stem for s in snaps],
    }


# ---------------------------------------------------------------- movers

def movers(n: int = 40) -> dict:
    """Last session's change for the biggest holdings and underlying funds, with each
    one's contribution to XEQT's move (weight x change, in basis points)."""

    def build():
        h = holdings()
        top = [c for c in h["companies"] if c.get("yahoo")][:n]
        funds = [f for f in h["funds"] if f.get("yahoo")]
        syms = list({*(c["yahoo"] for c in top), *(f["yahoo"] for f in funds)})
        px = yf.download(syms, period="7d", auto_adjust=True, progress=False, group_by="ticker", threads=True)

        def change(sym):
            try:
                s = px[sym]["Close"].dropna()
            except KeyError:
                return None, None
            if len(s) < 2:
                return None, None
            return _f(s.iloc[-1]), _f(s.iloc[-1] / s.iloc[-2] - 1)

        rows = []
        for c in top:
            last, chg = change(c["yahoo"])
            rows.append({
                "rank": c["rank"], "ticker": c["ticker"], "yahoo": c["yahoo"], "display": c["display"],
                "sector": c["sector"], "country": c["country"], "currency": c["currency"],
                "exchange": c["exchange"], "weight": c["weight"], "last": last, "change": chg,
                "contribution_bps": _f(c["weight"] * chg * 100) if chg is not None else None,
            })
        frows = []
        for f in funds:
            last, chg = change(f["yahoo"])
            frows.append({
                "ticker": f["ticker"], "label": f["label"], "weight": f["weight"], "last": last, "change": chg,
                "contribution_bps": _f(f["weight"] * chg * 100) if chg is not None else None,
            })
        return {"companies": rows, "funds": frows, "as_of": datetime.now().isoformat(timespec="minutes")}

    return cached(f"movers_{n}", 10 * 60, build)


def fund_performance() -> dict:
    """Trailing returns of each underlying fund, so you can see which sleeve is driving XEQT."""

    def build():
        out = []
        for f in holdings()["funds"]:
            tk, sym, label = f["ticker"], f["yahoo"], f["label"]
            if not sym:
                continue
            try:
                df = _history_df(sym)
            except Exception:
                continue
            adj = df["Adj Close"]
            last = adj.index[-1]

            def ret_since(when):
                base = adj[adj.index <= when]
                return _f(adj.iloc[-1] / base.iloc[-1] - 1) if len(base) else None

            out.append({
                "ticker": tk, "yahoo": sym, "label": label,
                "r1m": ret_since(last - pd.DateOffset(months=1)),
                "r3m": ret_since(last - pd.DateOffset(months=3)),
                "ytd": ret_since(pd.Timestamp(year=last.year, month=1, day=1) - pd.Timedelta(days=1)),
                "r1y": ret_since(last - pd.DateOffset(years=1)),
                "r3y": ret_since(last - pd.DateOffset(years=3)),
                "spark": [_f(round(v, 3)) for v in adj.iloc[-126:]],
            })
        return out

    return cached("fund_perf", 60 * 60, build)


# ---------------------------------------------------------------- news

NEWS_TOPICS = {
    "xeqt": ("XEQT", 'XEQT OR "iShares Core Equity ETF Portfolio" OR "all-in-one ETF" when:90d'),
    "holdings": ("Top holdings", None),  # built from the current top holdings
    "canada": ("Canada & TSX", 'TSX OR "Bank of Canada" OR "Canadian dollar" when:7d'),
    "global": ("Global markets", '"stock market" OR "Federal Reserve" OR "S&P 500" OR "MSCI" when:7d'),
}


NEWS_MAX_AGE_DAYS = 90


def _google_news(query: str, limit: int = 40, max_age_days: int = NEWS_MAX_AGE_DAYS) -> list[dict]:
    """Headlines for a Google News search, newest within max_age_days only (undated items are dropped)."""
    cutoff = datetime.now(timezone.utc) - timedelta(days=max_age_days)
    url = f"https://news.google.com/rss/search?q={quote_plus(query)}&hl=en-CA&gl=CA&ceid=CA:en"
    for attempt in range(3):
        try:
            r = requests.get(url, headers=UA, timeout=30)
            r.raise_for_status()
            break
        except requests.RequestException:
            if attempt == 2:
                raise
            time.sleep(1 + attempt)
    feed = feedparser.parse(r.content)
    items = []
    for e in feed.entries:
        try:
            published = parsedate_to_datetime(e.published)
        except Exception:
            continue
        if published < cutoff:
            continue
        src = e.get("source", {}).get("title", "") if hasattr(e, "get") else ""
        title = e.title
        if src and title.endswith(" - " + src):
            title = title[: -len(src) - 3]
        items.append({"title": title, "link": e.link, "source": src, "published": published.isoformat()})
        if len(items) >= limit:
            break
    return items


# First words too generic to identify a company on their own ("Canadian dollar",
# "Toronto stocks"); for these the whole cleaned name has to appear.
_GENERIC_FIRST = {
    "canadian", "toronto", "royal", "national", "american", "general", "first", "china", "japan",
    "united", "international", "bank", "global", "london", "deutsche", "swiss", "new", "great",
    "power", "energy", "capital", "west", "east", "north", "south", "pacific", "atlantic", "tokyo",
}
# Names the press actually uses, keyed by cleaned holding name.
_ALIASES = {
    "Alphabet": ["Google", "Alphabet"],
    "Meta Platforms": ["Meta", "Facebook"],
    "Royal Bank Of Canada": ["RBC", "Royal Bank"],
    "Toronto Dominion": ["TD Bank", "TD Securities", "Toronto-Dominion"],
    "Bank Of Montreal": ["BMO", "Bank of Montreal"],
    "Canadian Imperial Bank Of Commerce": ["CIBC"],
    "Bank Of Nova Scotia": ["Scotiabank"],
    "Berkshire Hathaway": ["Berkshire"],
    "Taiwan Semiconductor Manufacturing": ["TSMC", "Taiwan Semiconductor"],
    "Canadian Natural Resources": ["Canadian Natural"],
    "Canadian Pacific Kansas City": ["CPKC", "Canadian Pacific"],
    "Canadian National Railway": ["CN Rail", "Canadian National"],
    "Jpmorgan Chase": ["JPMorgan"],
    "Eli Lilly": ["Eli Lilly", "Lilly"],
}


def _news_keywords() -> list[dict]:
    """Top holdings as match targets, so each headline can say which XEQT holdings it touches."""
    h = holdings()
    seen, out = set(), []
    for c in h["companies"][:150]:
        name = c["display"]
        if name.lower() in seen:
            continue
        seen.add(name.lower())
        first = name.split(" ")[0]
        if name in _ALIASES:
            kws = _ALIASES[name]
        elif len(first) >= 5 and first.lower() not in _GENERIC_FIRST:
            kws = [first]
        else:
            kws = [name]
        pattern = re.compile(r"\b(" + "|".join(re.escape(k) for k in kws) + r")\b", re.I)
        out.append({"re": pattern, "display": name, "ticker": c["ticker"], "weight": c["weight"], "yahoo": c.get("yahoo")})
    return out


def news(topic: str) -> dict:
    if topic not in NEWS_TOPICS:
        topic = "xeqt"

    def build():
        label, q = NEWS_TOPICS[topic]
        if q is None:
            names = [c["display"] for c in holdings()["companies"][:8]]
            q = " OR ".join(f'"{n}"' for n in names) + " when:7d"
        items = _google_news(q)
        kws = _news_keywords()
        for it in items:
            hits = []
            for k in kws:
                if k["re"].search(it["title"]):
                    hits.append({"ticker": k["ticker"], "display": k["display"], "weight": k["weight"], "yahoo": k["yahoo"]})
            it["holdings"] = hits[:4]
            it["exposure"] = sum(hh["weight"] for hh in hits)
        items.sort(key=lambda i: i["published"] or "", reverse=True)
        return {"topic": topic, "label": label, "query": q, "items": items}

    return cached(f"news_{topic}", 15 * 60, build)


# ---------------------------------------------------------------- company detail

def company(yahoo: str) -> dict:
    def build():
        h = holdings()
        match = next((c for c in h["companies"] if c.get("yahoo") == yahoo), None)
        t = yf.Ticker(yahoo)
        try:
            info = t.info or {}
        except Exception:
            info = {}
        try:
            df = t.history(period="1y", auto_adjust=True)
            df.index = pd.to_datetime(df.index).tz_localize(None)
            hist = {"dates": [d.strftime("%Y-%m-%d") for d in df.index], "close": [_f(round(v, 4)) for v in df["Close"]]}
        except Exception:
            hist = {"dates": [], "close": []}
        keys = [
            "longName", "shortName", "sector", "industry", "country", "website", "longBusinessSummary",
            "currency", "marketCap", "currentPrice", "regularMarketPrice", "previousClose",
            "regularMarketChangePercent", "trailingPE", "forwardPE", "priceToBook",
            "dividendYield", "beta", "fiftyTwoWeekLow", "fiftyTwoWeekHigh", "fullTimeEmployees",
            "revenueGrowth", "profitMargins", "returnOnEquity", "recommendationKey",
            "targetMeanPrice", "numberOfAnalystOpinions",
        ]
        name = (match or {}).get("display") or info.get("shortName") or yahoo
        try:
            headlines = _google_news(f'"{name}" stock when:14d', limit=10)
        except Exception:
            headlines = []
        return {
            "yahoo": yahoo,
            "holding": match,
            "info": {k: info.get(k) for k in keys},
            "history": hist,
            "news": headlines,
        }

    return cached(f"company_{yahoo}", 60 * 60, build)
