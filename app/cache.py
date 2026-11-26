"""Tiny TTL cache: in-memory first, JSON on disk second, so restarts stay fast."""
import json
import threading
import time
from pathlib import Path

CACHE_DIR = Path(__file__).resolve().parent.parent / "data" / "cache"
CACHE_DIR.mkdir(parents=True, exist_ok=True)

_mem: dict[str, tuple[float, object]] = {}
_locks: dict[str, threading.Lock] = {}
_locks_guard = threading.Lock()


def _lock_for(key: str) -> threading.Lock:
    with _locks_guard:
        return _locks.setdefault(key, threading.Lock())


def _path(key: str) -> Path:
    safe = "".join(c if c.isalnum() or c in "-_." else "_" for c in key)
    return CACHE_DIR / f"{safe}.json"


def cached(key: str, ttl: int, fn):
    """Return fn() cached for ttl seconds. On fetch failure, serve stale data if any."""
    now = time.time()
    hit = _mem.get(key)
    if hit and now - hit[0] < ttl:
        return hit[1]

    with _lock_for(key):
        hit = _mem.get(key)
        if hit and time.time() - hit[0] < ttl:
            return hit[1]

        p = _path(key)
        stale = None
        if p.exists():
            try:
                blob = json.loads(p.read_text(encoding="utf-8"))
                if time.time() - blob["t"] < ttl:
                    _mem[key] = (blob["t"], blob["v"])
                    return blob["v"]
                stale = blob["v"]
            except (ValueError, KeyError):
                pass

        try:
            value = fn()
        except Exception:
            if stale is not None:
                return stale
            raise

        t = time.time()
        _mem[key] = (t, value)
        p.write_text(json.dumps({"t": t, "v": value}), encoding="utf-8")
        return value


def clear(keep_prefixes: tuple[str, ...] = ()) -> None:
    """Drop cached entries (memory and disk), except keys starting with keep_prefixes."""
    for k in list(_mem):
        if not k.startswith(keep_prefixes):
            _mem.pop(k, None)
    for p in CACHE_DIR.glob("*.json"):
        if not p.stem.startswith(keep_prefixes):
            p.unlink(missing_ok=True)
