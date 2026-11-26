"""FastAPI app: JSON API under /api, the single-page UI at /."""
import math
from pathlib import Path

from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from . import cache, data

STATIC = Path(__file__).resolve().parent.parent / "static"
app = FastAPI(title="XEQT Tracker")
app.add_middleware(GZipMiddleware, minimum_size=2000)


def _clean(o):
    """Replace NaN/inf (which Yahoo sometimes returns) so the payload is valid JSON."""
    if isinstance(o, float):
        return None if math.isnan(o) or math.isinf(o) else o
    if isinstance(o, dict):
        return {k: _clean(v) for k, v in o.items()}
    if isinstance(o, list):
        return [_clean(v) for v in o]
    return o


def _ok(fn, *args):
    try:
        return JSONResponse(_clean(fn(*args)))
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Upstream data unavailable: {e}")


@app.get("/api/summary")
def summary():
    return _ok(data.summary)


@app.get("/api/history")
def history():
    return _ok(data.history)


@app.get("/api/benchmarks")
def benchmarks():
    return data.BENCHMARKS


@app.get("/api/compare")
def compare(symbols: str = Query("")):
    return _ok(data.compare, [s for s in symbols.split(",") if s])


@app.get("/api/holdings")
def holdings():
    return _ok(data.holdings)


@app.get("/api/holdings/changes")
def holdings_changes():
    return _ok(data.holdings_changes)


@app.get("/api/movers")
def movers():
    return _ok(data.movers)


@app.get("/api/funds")
def funds():
    return _ok(data.fund_performance)


@app.get("/api/news")
def news(topic: str = "xeqt"):
    return _ok(data.news, topic)


@app.get("/api/company/{yahoo}")
def company(yahoo: str):
    return _ok(data.company, yahoo)


@app.post("/api/refresh")
def refresh():
    # The holdings file only changes once a day and benchmark history is slow to
    # pull, so those stay cached; prices, movers and news are refetched.
    cache.clear(keep_prefixes=("holdings_", "cmp_", "fund_perf", "company_"))
    return {"ok": True}


app.mount("/static", StaticFiles(directory=STATIC), name="static")


@app.get("/")
def index():
    return FileResponse(STATIC / "index.html")
