/* XEQT Tracker — client. Vanilla JS + Chart.js. */
(() => {
  "use strict";

  // ------------------------------------------------------------ utils
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
  };

  const nf = (d) => new Intl.NumberFormat("en-CA", { minimumFractionDigits: d, maximumFractionDigits: d });
  const money = (v, d = 2) => (v == null ? "—" : "$" + nf(d).format(v));
  const pct = (v, d = 2, sign = true) => (v == null ? "—" : (sign && v > 0 ? "+" : "") + nf(d).format(v * 100) + "%");
  const big = (v) => {
    if (v == null) return "—";
    const a = Math.abs(v);
    if (a >= 1e12) return "$" + nf(2).format(v / 1e12) + "T";
    if (a >= 1e9) return "$" + nf(1).format(v / 1e9) + "B";
    if (a >= 1e6) return "$" + nf(1).format(v / 1e6) + "M";
    if (a >= 1e3) return "$" + nf(1).format(v / 1e3) + "K";
    return "$" + nf(0).format(v);
  };
  const cls = (v) => (v == null ? "" : v > 0 ? "up" : v < 0 ? "down" : "");
  const arrow = (v) => (v == null ? "" : v > 0 ? "▲ " : v < 0 ? "▼ " : "");
  const fmtDate = (s, opts = { year: "numeric", month: "short", day: "numeric" }) =>
    new Date(s.length === 10 ? s + "T12:00:00" : s).toLocaleDateString("en-CA", opts);
  const ago = (iso) => {
    if (!iso) return "";
    const m = (Date.now() - new Date(iso)) / 60000;
    if (m < 60) return Math.max(1, Math.round(m)) + "m ago";
    if (m < 1440) return Math.round(m / 60) + "h ago";
    if (m < 1440 * 30) return Math.round(m / 1440) + "d ago";
    return fmtDate(iso);
  };
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  async function api(path) {
    const r = await fetch(path);
    if (!r.ok) {
      let msg = r.statusText;
      try { msg = (await r.json()).detail || msg; } catch { /* not json */ }
      throw new Error(msg);
    }
    return r.json();
  }
  const errBox = (el, e) => { el.innerHTML = `<div class="error">Couldn't load this: ${esc(e.message)}</div>`; };

  // ------------------------------------------------------------ state
  const S = {
    summary: null, hist: null, holdings: null, movers: null, funds: null,
    benchmarks: {}, cmp: {},
    range: "MAX", mode: "price",
    total: true, ma: false, log: false,
    selected: [],       // [{sym, slot}] — slot sticks to the fund while it's selected
    newsTopic: "xeqt", newsCache: {},
    hSort: { key: "weight", dir: -1 }, hPage: 0, hFilter: { q: "", sector: "", country: "" },
    position: store.get("xeqt.position", { units: "", cost: "" }),
  };
  const charts = {};

  // ------------------------------------------------------------ theme
  const root = document.documentElement;
  const savedTheme = store.get("xeqt.theme", null);
  if (savedTheme) root.dataset.theme = savedTheme;
  $("#theme").addEventListener("click", () => {
    const dark = root.dataset.theme ? root.dataset.theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
    root.dataset.theme = dark ? "light" : "dark";
    store.set("xeqt.theme", root.dataset.theme);
    redrawCharts();
  });
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { if (!root.dataset.theme) redrawCharts(); });

  // ------------------------------------------------------------ tabs
  function show(view) {
    $$(".tab").forEach((t) => t.setAttribute("aria-selected", String(t.dataset.view === view)));
    $$(".view").forEach((v) => v.classList.toggle("active", v.id === "view-" + view));
    store.set("xeqt.view", view);
    history.replaceState(null, "", view === "overview" ? location.pathname : "#" + view);
    if (view === "performance") renderPerformance();
    if (view === "holdings") renderHoldingsView();
    if (view === "news") loadNews(S.newsTopic);
    if (view === "forecast") renderForecast();
    window.scrollTo({ top: 0 });
  }
  $$(".tab").forEach((t) => t.addEventListener("click", () => show(t.dataset.view)));
  document.addEventListener("click", (e) => {
    const g = e.target.closest("[data-goto]");
    if (g) { e.preventDefault(); show(g.dataset.goto); }
  });

  // ------------------------------------------------------------ clock + TSX hours
  // TSX: 9:30–16:00 Eastern on weekdays, 13:00 close on Christmas Eve, closed on its holidays.
  const ET = "America/Toronto";
  const etParts = (ts) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
      timeZone: ET, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
    }).formatToParts(ts).map((x) => [x.type, +x.value]));
    return { y: p.year, m: p.month, d: p.day, h: p.hour, mi: p.minute, s: p.second };
  };
  // instant (ms) of a wall-clock time in Eastern, DST-aware
  const etInstant = (y, m, d, h, mi) => {
    let guess = Date.UTC(y, m - 1, d, h, mi);
    for (let i = 0; i < 2; i++) {
      const p = etParts(guess);
      guess -= Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi) - Date.UTC(y, m - 1, d, h, mi);
    }
    return guess;
  };
  const ymd = (y, m, d) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const holidayCache = {};
  function tsxHolidays(y) {
    if (holidayCache[y]) return holidayCache[y];
    const dow = (m, d) => new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    const nthMonday = (m, n) => 1 + ((8 - dow(m, 1)) % 7) + (n - 1) * 7;
    const shiftWeekend = (m, d) => { const w = dow(m, d); return w === 6 ? d + 2 : w === 0 ? d + 1 : d; };
    // Easter (anonymous Gregorian algorithm) → Good Friday
    const a = y % 19, b = Math.floor(y / 100), c = y % 100, dd = Math.floor(b / 4), e = b % 4;
    const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), hh = (19 * a + b - dd - g + 15) % 30;
    const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - hh - k) % 7, mm = Math.floor((a + 11 * hh + 22 * l) / 451);
    const em = Math.floor((hh + l - 7 * mm + 114) / 31), ed = ((hh + l - 7 * mm + 114) % 31) + 1;
    const gf = new Date(Date.UTC(y, em - 1, ed - 2));
    const victoria = 25 - ((dow(5, 25) + 6) % 7 || 7); // Monday before May 25
    const xmas = dow(12, 25);
    const [xd, bd] = xmas === 6 ? [27, 28] : xmas === 0 ? [26, 27] : xmas === 5 ? [25, 28] : [25, 26];
    const set = new Set([
      ymd(y, 1, shiftWeekend(1, 1)),
      ymd(y, 2, nthMonday(2, 3)),                                   // Family Day
      ymd(y, gf.getUTCMonth() + 1, gf.getUTCDate()),                // Good Friday
      ymd(y, 5, victoria),
      ymd(y, 7, shiftWeekend(7, 1)),                                // Canada Day
      ymd(y, 8, nthMonday(8, 1)),                                   // Civic Holiday
      ymd(y, 9, nthMonday(9, 1)),                                   // Labour Day
      ymd(y, 10, nthMonday(10, 2)),                                 // Thanksgiving
      ymd(y, 12, xd), ymd(y, 12, bd),                               // Christmas, Boxing Day
    ]);
    return (holidayCache[y] = set);
  }
  const isTradingDay = (y, m, d) => {
    const w = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    return w !== 0 && w !== 6 && !tsxHolidays(y).has(ymd(y, m, d));
  };
  function tsxStatus(now) {
    const t = etParts(now);
    for (let i = 0; i < 14; i++) {
      const day = new Date(Date.UTC(t.y, t.m - 1, t.d + i));
      const y = day.getUTCFullYear(), m = day.getUTCMonth() + 1, d = day.getUTCDate();
      if (!isTradingDay(y, m, d)) continue;
      const open = etInstant(y, m, d, 9, 30);
      const close = m === 12 && d === 24 ? etInstant(y, m, d, 13, 0) : etInstant(y, m, d, 16, 0);
      if (now < open) return { open: false, at: open };
      if (now < close) return { open: true, at: close };
    }
    return null;
  }
  const countdown = (ms) => {
    const mins = Math.max(0, Math.ceil(ms / 60000));
    const dd = Math.floor(mins / 1440), h = Math.floor((mins % 1440) / 60), mi = mins % 60;
    return dd ? `${dd}d ${h}h ${mi}m` : h ? `${h}h ${mi}m` : `${mi}m`;
  };
  const phone = matchMedia("(max-width: 720px)");
  function tickClock() {
    const now = Date.now();
    const compact = phone.matches;
    $("#clock-time").textContent = new Date(now).toLocaleString("en-CA", compact
      ? { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }
      : { weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit" });
    $("#clock-time").dateTime = new Date(now).toISOString();
    const st = tsxStatus(now);
    if (!st) return;
    $("#clock-mkt").classList.toggle("open", st.open);
    $("#clock-mkt-text").innerHTML = st.open
      ? `<b>TSX open</b> · closes in ${countdown(st.at - now)}`
      : `<b>TSX closed</b> · opens in ${countdown(st.at - now)}`;
    $("#clock-mkt").title = `${st.open ? "Closes" : "Opens"} ${new Date(st.at).toLocaleString("en-CA", { weekday: "long", hour: "numeric", minute: "2-digit", timeZoneName: "short" })}`;
  }
  tickClock();
  setInterval(tickClock, 1000);

  // ------------------------------------------------------------ chart setup
  const crosshair = {
    id: "crosshair",
    afterDraw(chart) {
      const a = chart.tooltip?.getActiveElements?.();
      if (!a || !a.length) return;
      const x = a[0].element.x, { top, bottom } = chart.chartArea, ctx = chart.ctx;
      ctx.save();
      ctx.strokeStyle = css("--muted");
      ctx.globalAlpha = 0.5;
      ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x, bottom); ctx.stroke();
      ctx.restore();
    },
  };
  Chart.register(crosshair);

  function baseOptions() {
    Chart.defaults.font.family = "'Plus Jakarta Sans', system-ui, sans-serif";
    Chart.defaults.font.size = 11.5;
    Chart.defaults.color = css("--muted");
    return {
      responsive: true, maintainAspectRatio: false, animation: false, normalized: true,
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: css("--surface"), borderColor: css("--border"), borderWidth: 1,
          titleColor: css("--text"), bodyColor: css("--text-2"), padding: 10, cornerRadius: 0,
          titleFont: { weight: "700" }, bodyFont: { family: "'JetBrains Mono', monospace", size: 11.5 },
          boxWidth: 10, boxHeight: 3, usePointStyle: false,
        },
      },
      scales: {
        x: { grid: { display: false }, border: { color: css("--border") }, ticks: { maxRotation: 0, autoSkipPadding: 24 } },
        y: { grid: { color: css("--grid") }, border: { display: false }, ticks: { padding: 8 } },
      },
    };
  }
  function makeChart(id, config) {
    charts[id]?.destroy();
    charts[id] = new Chart(document.getElementById(id), config);
    return charts[id];
  }
  function redrawCharts() {
    renderPriceChart();
    if (S.hist && $("#view-performance").classList.contains("active")) renderPerformance(true);
    if (fcReady && $("#view-forecast").classList.contains("active")) renderForecast();
    if (S.drawerData) renderDrawerChart(S.drawerData);
  }
  const series = (n) => css("--s" + n);

  // ------------------------------------------------------------ header + hero
  function renderSummary() {
    const s = S.summary, h = S.hist;
    const last = h ? h.close[h.close.length - 1] : null;
    const px = s?.regularMarketPrice ?? last;
    const chg = s?.regularMarketChange, chgPct = s?.regularMarketChangePercent != null ? s.regularMarketChangePercent / 100 : null;

    $("#tk-px").textContent = money(px);
    $("#tk-chg").className = "chg num " + cls(chg);
    $("#tk-chg").textContent = chg != null ? `${arrow(chg)}${pct(chgPct)}` : "";
    $("#hero-px").innerHTML = `${money(px)}<small>CAD</small>`;
    $("#hero-chg").className = "chg num " + cls(chg);
    $("#hero-chg").textContent = chg != null ? `${arrow(chg)}${chg > 0 ? "+" : ""}${nf(2).format(chg)} (${pct(chgPct)}) today` : "";
    if (s?.longName) $("#fund-name").textContent = s.longName;
    const t = s?.regularMarketTime ? new Date(s.regularMarketTime * 1000) : null;
    $("#hero-asof").textContent = t ? `As of ${t.toLocaleString("en-CA", { dateStyle: "medium", timeStyle: "short" })} · ${s.marketState === "REGULAR" ? "market open" : "market closed"} · delayed ${s.exchangeDataDelayedBy ?? 15} min` : "";

    const lo = s?.fiftyTwoWeekLow, hi = s?.fiftyTwoWeekHigh;
    if (lo != null && hi != null && px != null) {
      const p = Math.min(100, Math.max(0, ((px - lo) / (hi - lo)) * 100));
      $("#r52-fill").style.width = p + "%";
      $("#r52-dot").style.left = p + "%";
      $("#r52-lo").textContent = money(lo);
      $("#r52-hi").textContent = money(hi);
    }

    const ath = h?.price_stats.all_time_high;
    const ytd = h ? (() => {
      const y = h.yearly[h.yearly.length - 1]; return y?.total;
    })() : null;
    const kpis = [
      ["Net assets", big(S.holdings?.net_assets ?? s?.netAssets), S.holdings ? `Holdings file ${S.holdings.as_of}` : ""],
      ["Management fee (MER)", s?.netExpenseRatio != null ? nf(2).format(s.netExpenseRatio) + "%" : "—", "per year"],
      ["Distribution yield", s?.yield != null ? pct(s.yield, 2, false) : "—", "trailing 12 months"],
      ["YTD total return", `<span class="${cls(ytd)}">${pct(ytd)}</span>`, "distributions reinvested"],
      ["From all-time high", ath && px ? `<span class="${cls(px / ath - 1)}">${pct(px / ath - 1)}</span>` : "—", ath ? `High ${money(ath)} · ${fmtDate(h.price_stats.all_time_high_date)}` : ""],
      ["Since inception", h ? `<span class="${cls(h.stats.total_return)}">${pct(h.stats.total_return, 1)}</span>` : "—", h ? `${pct(h.stats.cagr, 1, false)} a year for ${nf(1).format(h.stats.years)} yrs` : ""],
      ["P/E · 3-yr beta", `${s?.trailingPE ? nf(1).format(s.trailingPE) : "—"} · ${s?.beta3Year ?? "—"}`, "blended across holdings"],
      ["Companies owned", S.holdings ? nf(0).format(S.holdings.count) : "—", S.holdings ? `via ${S.holdings.funds.filter((f) => f.asset_class === "Equity").length} iShares ETFs` : ""],
    ];
    $("#kpis").innerHTML = kpis.map(([k, v, sub]) => `<div class="kpi"><div class="k">${k}</div><div class="v num">${v}</div><div class="s">${esc(sub)}</div></div>`).join("");
    renderPosition();
  }

  // ------------------------------------------------------------ price chart
  const RANGE_MONTHS = { "1M": 1, "3M": 3, "6M": 6, "1Y": 12, "3Y": 36, "5Y": 60 };
  function rangeStartIdx(dates) {
    if (S.range === "MAX") return 0;
    const last = new Date(dates[dates.length - 1] + "T12:00:00");
    let start;
    if (S.range === "YTD") start = new Date(last.getFullYear() - 1, 11, 31);
    else { start = new Date(last); start.setMonth(start.getMonth() - RANGE_MONTHS[S.range]); }
    const iso = start.toISOString().slice(0, 10);
    // last trading day on or before the start date, so the % change covers the full window
    let i = dates.findIndex((d) => d > iso);
    return i <= 0 ? 0 : i - 1;
  }
  function sma(arr, n) {
    const out = new Array(arr.length).fill(null);
    let sum = 0;
    for (let i = 0; i < arr.length; i++) {
      sum += arr[i];
      if (i >= n) sum -= arr[i - n];
      if (i >= n - 1) out[i] = sum / n;
    }
    return out;
  }

  function renderBenchPills() {
    $("#bench-pills").innerHTML = Object.entries(S.benchmarks).map(([sym, name]) => {
      const sel = S.selected.find((x) => x.sym === sym);
      return `<button class="pill" data-sym="${sym}" aria-pressed="${!!sel}">${sel ? `<span class="sw" style="background:${series(sel.slot)}"></span>` : ""}${esc(name)}</button>`;
    }).join("");
  }
  $("#bench-pills").addEventListener("click", async (e) => {
    const b = e.target.closest(".pill"); if (!b) return;
    const sym = b.dataset.sym;
    const i = S.selected.findIndex((x) => x.sym === sym);
    if (i >= 0) S.selected.splice(i, 1);
    else {
      const used = S.selected.map((x) => x.slot);
      const slot = [2, 3, 4, 5].find((n) => !used.includes(n));
      if (!slot) { flash(b, "Up to 4 at a time"); return; }
      S.selected.push({ sym, slot });
      if (!S.cmp[sym]) {
        try { Object.assign(S.cmp, await api("/api/compare?symbols=" + encodeURIComponent(sym))); }
        catch (err) { S.selected = S.selected.filter((x) => x.sym !== sym); flash(b, "Unavailable"); renderBenchPills(); return; }
      }
      if (S.mode === "price") setMode("pct");
    }
    renderBenchPills();
    renderPriceChart();
  });
  function flash(el, text) {
    const old = el.innerHTML; el.textContent = text;
    setTimeout(() => { el.innerHTML = old; }, 1400);
  }

  function setMode(m) {
    S.mode = m;
    $$("#mode-seg button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.m === m)));
    $("#opt-total").disabled = m === "price";
    $("#opt-total").closest(".toggle").style.opacity = m === "price" ? 0.5 : 1;
    $("#opt-ma").disabled = m !== "price";
    $("#opt-ma").closest(".toggle").style.opacity = m !== "price" ? 0.5 : 1;
    $("#opt-log").disabled = m === "pct";
    $("#opt-log").closest(".toggle").style.opacity = m === "pct" ? 0.5 : 1;
  }
  $("#range-seg").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    S.range = b.dataset.r;
    $$("#range-seg button").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    store.set("xeqt.range", S.range);
    renderPriceChart();
  });
  $("#mode-seg").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    setMode(b.dataset.m);
    if (S.mode === "price" && S.selected.length) { S.selected = []; renderBenchPills(); }
    renderPriceChart();
  });
  $("#opt-total").addEventListener("change", (e) => { S.total = e.target.checked; renderPriceChart(); });
  $("#opt-ma").addEventListener("change", (e) => { S.ma = e.target.checked; renderPriceChart(); });
  $("#opt-log").addEventListener("change", (e) => { S.log = e.target.checked; renderPriceChart(); });

  function renderPriceChart() {
    const h = S.hist; if (!h) return;
    const i0 = rangeStartIdx(h.dates);
    const dates = h.dates.slice(i0);
    const xs = dates.map((d) => new Date(d + "T12:00:00").getTime());
    const useAdj = S.mode !== "price" && (S.total || S.selected.length > 0);
    const raw = (useAdj ? h.adj : h.close).slice(i0);
    const base = raw[0];
    const tf = S.mode === "growth" ? (v) => (10000 * v) / base : S.mode === "pct" ? (v) => (v / base - 1) * 100 : (v) => v;

    const ds = [{
      label: "XEQT", data: xs.map((x, i) => ({ x, y: tf(raw[i]) })),
      borderColor: series(1), backgroundColor: series(1), borderWidth: 2, pointRadius: 0, pointHoverRadius: 4,
      pointHoverBackgroundColor: series(1), pointHoverBorderColor: css("--surface"), pointHoverBorderWidth: 2, tension: 0,
      fill: S.mode === "price" && !S.selected.length ? { target: "start", above: hexA(series(1), 0.07) } : false,
    }];

    if (S.mode === "price" && S.ma) {
      [[50, 2], [200, 4]].forEach(([n, slot]) => {
        const m = sma(h.close, n).slice(i0);
        ds.push({ label: `${n}-day avg`, data: xs.map((x, i) => ({ x, y: m[i] })), borderColor: series(slot), borderWidth: 1.5, borderDash: [5, 4], pointRadius: 0, pointHoverRadius: 0 });
      });
    }

    for (const { sym, slot } of S.selected) {
      const c = S.cmp[sym]; if (!c || c.error) continue;
      const map = new Map(c.dates.map((d, i) => [d, c.adj[i]]));
      let b0 = null;
      const pts = [];
      dates.forEach((d, i) => {
        const v = map.get(d); if (v == null) return;
        if (b0 == null) b0 = v;
        const y = S.mode === "growth" ? (10000 * v) / b0 : (v / b0 - 1) * 100;
        pts.push({ x: xs[i], y });
      });
      ds.push({ label: c.name, data: pts, borderColor: series(slot), backgroundColor: series(slot), borderWidth: 2, pointRadius: 0, pointHoverRadius: 4, pointHoverBorderColor: css("--surface"), pointHoverBorderWidth: 2 });
    }

    const fmtY = S.mode === "pct" ? (v) => (v > 0 ? "+" : "") + nf(1).format(v) + "%" : S.mode === "growth" ? (v) => "$" + nf(0).format(v) : (v) => "$" + nf(2).format(v);
    const o = baseOptions();
    o.parsing = false;
    o.scales.x = { ...o.scales.x, type: "time", time: { tooltipFormat: "MMM d, yyyy" } };
    o.scales.y.type = S.log && S.mode !== "pct" ? "logarithmic" : "linear";
    o.scales.y.ticks.callback = (v) => fmtY(v);
    if (S.mode === "pct") o.scales.y.grid.color = (c) => (c.tick.value === 0 ? css("--border") : css("--grid"));
    o.plugins.tooltip.callbacks = { label: (c) => ` ${c.dataset.label.padEnd(10)} ${fmtY(c.parsed.y)}` };
    o.plugins.tooltip.filter = (c) => c.parsed.y != null;
    makeChart("price-chart", { type: "line", data: { datasets: ds }, options: o });

    // legend — always present once there are 2+ series
    $("#price-legend").innerHTML = ds.length > 1
      ? ds.map((d) => `<span><i style="background:${d.borderColor};${d.borderDash ? "height:2px" : ""}"></i>${esc(d.label)}</span>`).join("")
      : "";
    const modeLbl = { price: "Market price", growth: "Growth of $10,000", pct: "Cumulative return" }[S.mode];
    $("#hist-label").textContent = `${modeLbl}${useAdj ? " · total return" : ""} · ${fmtDate(dates[0], { month: "short", year: "numeric" })} – now`;

    // stats for the visible window
    const close = h.close.slice(i0), adj = h.adj.slice(i0), hi = h.high.slice(i0), lo = h.low.slice(i0);
    const pr = close[close.length - 1] / close[0] - 1, tr = adj[adj.length - 1] / adj[0] - 1;
    const yrs = (xs[xs.length - 1] - xs[0]) / (365.25 * 864e5);
    let peak = -Infinity, mdd = 0;
    for (const v of adj) { peak = Math.max(peak, v); mdd = Math.min(mdd, v / peak - 1); }
    const hiV = Math.max(...hi), loV = Math.min(...lo);
    $("#range-stats").innerHTML = [
      ["Price change", `<span class="${cls(pr)}">${pct(pr)}</span>`, `${money(close[0])} → ${money(close[close.length - 1])}`],
      ["Total return", `<span class="${cls(tr)}">${pct(tr)}</span>`, yrs >= 1 ? `${pct(Math.pow(1 + tr, 1 / yrs) - 1)} / yr` : "distributions reinvested"],
      ["Range high", money(hiV), fmtDate(dates[hi.indexOf(hiV)])],
      ["Range low", money(loV), fmtDate(dates[lo.indexOf(loV)])],
      ["Worst drop", `<span class="${cls(mdd)}">${pct(mdd)}</span>`, "peak to trough"],
    ].map(([k, v, s]) => `<div><div class="k">${k}</div><div class="v num">${v}</div><div class="muted num" style="font-size:12px">${s}</div></div>`).join("");
  }
  function hexA(hex, a) {
    const m = hex.replace("#", "");
    const n = parseInt(m.length === 3 ? m.split("").map((c) => c + c).join("") : m, 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  }

  // ------------------------------------------------------------ movers
  function dbars(rows, valueKey, fmt, labelFn, maxAbs) {
    const m = maxAbs || Math.max(...rows.map((r) => Math.abs(r[valueKey] || 0)), 1e-9);
    return rows.map((r) => {
      const v = r[valueKey] || 0, w = (Math.abs(v) / m) * 50;
      return `<div class="dbar${r.yahoo ? " click" : ""}" ${r.yahoo ? `data-yahoo="${esc(r.yahoo)}" role="button" tabindex="0" style="cursor:pointer"` : ""} title="${esc(labelFn(r, true))}">
        <div class="lbl">${labelFn(r)}</div>
        <div class="track"><div class="bar ${v >= 0 ? "pos" : "neg"}" style="width:${w}%"></div></div>
        <div class="val ${cls(v)}">${fmt(v)}</div></div>`;
    }).join("");
  }
  function renderMovers() {
    const m = S.movers; if (!m) return;
    const bps = (v) => (v > 0 ? "+" : "") + nf(1).format(v);
    const funds = m.funds.filter((f) => f.contribution_bps != null);
    const total = funds.reduce((a, f) => a + f.contribution_bps, 0);
    $("#fund-contrib").innerHTML = dbars(funds, "contribution_bps", bps,
      (f, plain) => plain ? `${f.ticker} ${f.label}: ${pct(f.change)} move × ${nf(1).format(f.weight)}% weight` : `${esc(f.ticker)} <small>${esc(f.label)} · ${pct(f.change)}</small>`)
      + `<div class="dbar" style="border-top:1px solid var(--divider);margin-top:4px;padding-top:8px"><div class="lbl"><b>Estimated total</b></div><div></div><div class="val ${cls(total)}"><b>${bps(total)}</b></div></div>`;
    const cos = m.companies.filter((c) => c.contribution_bps != null);
    const sorted = [...cos].sort((a, b) => b.contribution_bps - a.contribution_bps);
    const maxAbs = Math.max(...cos.map((c) => Math.abs(c.contribution_bps)), 1e-9);
    const lab = (c, plain) => plain ? `${c.display}: ${pct(c.change)} × ${nf(2).format(c.weight)}%` : `${esc(c.display)} <small>${pct(c.change)}</small>`;
    $("#lifts").innerHTML = dbars(sorted.filter((c) => c.contribution_bps > 0).slice(0, 6), "contribution_bps", bps, lab, maxAbs) || `<div class="muted">None</div>`;
    $("#drags").innerHTML = dbars(sorted.filter((c) => c.contribution_bps < 0).reverse().slice(0, 6), "contribution_bps", bps, lab, maxAbs) || `<div class="muted">None</div>`;
  }

  // ------------------------------------------------------------ position
  // units × avg cost = total paid. Whichever of cost/total you type, the other follows;
  // changing units keeps the avg cost and recomputes the total.
  const round = (v, d) => String(+v.toFixed(d));
  function syncPosition(src) {
    const u = parseFloat($("#pos-units").value), c = parseFloat($("#pos-cost").value), t = parseFloat($("#pos-total").value);
    if (src === "total") {
      $("#pos-cost").value = u > 0 && t >= 0 ? round(t / u, 4) : "";
    } else if (u > 0 && c >= 0) {
      $("#pos-total").value = round(u * c, 2);
    } else if (src === "cost" || src === "units") {
      $("#pos-total").value = "";
    }
    S.position = { units: $("#pos-units").value, cost: $("#pos-cost").value };
    store.set("xeqt.position", S.position);
    renderPosition();
    if (S.holdings) renderHoldingsTable();
    if (fcReady) renderForecast();
  }
  $("#pos-units").value = S.position.units ?? "";
  $("#pos-cost").value = S.position.cost ?? "";
  {
    const u = parseFloat(S.position.units), c = parseFloat(S.position.cost);
    if (u > 0 && c >= 0) $("#pos-total").value = round(u * c, 2);
  }
  ["units", "cost", "total"].forEach((k) => $("#pos-" + k).addEventListener("input", () => syncPosition(k)));
  const positionValue = () => {
    const units = parseFloat(S.position.units);
    const px = S.summary?.regularMarketPrice ?? (S.hist ? S.hist.close[S.hist.close.length - 1] : null);
    return units > 0 && px ? units * px : null;
  };
  function renderPosition() {
    const units = parseFloat(S.position.units), cost = parseFloat(S.position.cost);
    const val = positionValue();
    if (!val) {
      $("#pos-out").innerHTML = "";
      $("#pos-look").innerHTML = `<div class="muted" style="font-size:13px">Enter your units to see your value, gain, expected distributions and exactly how much of your money sits in each company.</div>`;
      return;
    }
    const gain = cost > 0 ? val - units * cost : null;
    const dayChg = S.summary?.regularMarketChange != null ? units * S.summary.regularMarketChange : null;
    const income = S.summary?.yield != null ? val * S.summary.yield : null;
    $("#pos-out").innerHTML = [
      ["Market value", money(val)],
      ["Today", dayChg != null ? `<span class="${cls(dayChg)}">${dayChg > 0 ? "+" : ""}${money(dayChg)}</span>` : "—"],
      ["Unrealized gain", gain != null ? `<span class="${cls(gain)}">${gain > 0 ? "+" : ""}${money(gain)} <small style="font-size:13px">${pct(gain / (units * cost))}</small></span>` : "—"],
      ["Est. distributions / yr", income != null ? money(income) : "—"],
    ].map(([k, v]) => `<div><div class="k">${k}</div><div class="v num">${v}</div></div>`).join("");
    if (S.holdings) {
      const top = S.holdings.companies.slice(0, 5);
      $("#pos-look").innerHTML = `<div class="ctl-label" style="margin-bottom:8px">Your money, look-through</div><div class="hbars">` +
        top.map((c) => `<div class="hbar button" data-yahoo="${esc(c.yahoo || "")}" role="button" tabindex="0"><div class="lbl">${esc(c.display)}</div><div class="track"><div class="bar" style="width:${(c.weight / top[0].weight) * 100}%"></div></div><div class="val">${money((val * c.weight) / 100, 0)}</div></div>`).join("") +
        `</div><div class="muted" style="font-size:12px;margin-top:10px">…plus ${nf(0).format(S.holdings.count - 5)} more companies. Full list under Holdings.</div>`;
    }
  }

  // ------------------------------------------------------------ allocation
  function renderAllocation() {
    const h = S.holdings; if (!h) return;
    $("#alloc-asof").textContent = "As of " + h.as_of;
    const eq = h.funds.filter((f) => f.asset_class === "Equity");
    const cash = h.funds.filter((f) => f.asset_class !== "Equity").reduce((a, f) => a + f.weight, 0);
    const rows = eq.map((f, i) => ({ ...f, color: series((i % 5) + 1) }));
    if (cash > 0) rows.push({ ticker: "Cash", label: "Cash & other", weight: cash, color: css("--muted") });
    $("#alloc").innerHTML = `
      <div class="stack" role="img" aria-label="Allocation by underlying fund">${rows.map((r) => `<div title="${esc(r.ticker)} ${nf(2).format(r.weight)}%" style="flex:${r.weight};background:${r.color}"></div>`).join("")}</div>
      <div class="alloc-list">${rows.map((r) => `<div class="alloc-row"><span class="sw" style="background:${r.color}"></span><span class="tk">${esc(r.ticker)}</span><span>${esc(r.label)}</span><span class="r num" style="text-align:right;font-weight:700">${nf(2).format(r.weight)}%</span></div>`).join("")}</div>
      <div class="muted" style="font-size:12px;margin-top:12px">Regions after look-through: ${h.countries.slice(0, 4).map((c) => `${esc(c.name)} ${nf(1).format(c.weight)}%`).join(" · ")}</div>`;
  }

  // ------------------------------------------------------------ performance view
  let perfDrawn = false;
  function renderPerformance(force) {
    const h = S.hist; if (!h || (perfDrawn && !force)) return;
    perfDrawn = true;
    const st = h.stats;
    $("#perf-tiles").innerHTML = [
      ["Total return", pct(st.total_return, 1), `since ${fmtDate(st.start)}`, st.total_return],
      ["Annualized (CAGR)", pct(st.cagr), `over ${nf(1).format(st.years)} years`, st.cagr],
      ["Volatility", pct(st.volatility, 1, false), "annualized std. dev."],
      ["Return per unit of risk", nf(2).format(st.return_per_risk), "CAGR ÷ volatility"],
      ["Max drawdown", pct(st.max_drawdown, 1), `${fmtDate(st.max_dd_peak)} → ${fmtDate(st.max_dd_trough)}${st.max_dd_recovered ? ` · recovered ${fmtDate(st.max_dd_recovered)}` : ""}`, st.max_drawdown],
      ["Best day", pct(st.best_day.ret), fmtDate(st.best_day.date), st.best_day.ret],
      ["Worst day", pct(st.worst_day.ret), fmtDate(st.worst_day.date), st.worst_day.ret],
      ["Up days", pct(st.pct_up_days, 1, false), `of ${nf(0).format(st.trading_days)} trading days`],
    ].map(([k, v, s, sign]) => `<div class="tile"><div class="k">${k}</div><div class="v num ${sign != null ? cls(sign) : ""}">${v}</div><div class="s">${esc(s)}</div></div>`).join("");

    // annual
    const o = baseOptions();
    o.scales.y.ticks.callback = (v) => nf(0).format(v) + "%";
    o.scales.y.grid.color = (c) => (c.tick.value === 0 ? css("--border") : css("--grid"));
    o.plugins.tooltip.callbacks = { label: (c) => ` ${c.dataset.label}: ${(c.parsed.y > 0 ? "+" : "") + nf(2).format(c.parsed.y)}%` };
    o.datasets = { bar: { borderRadius: 4, borderSkipped: "start", categoryPercentage: 0.7, barPercentage: 0.9 } };
    makeChart("annual-chart", {
      type: "bar",
      data: {
        labels: h.yearly.map((y) => y.year + (y.partial ? "*" : "")),
        datasets: [
          { label: "Total return", data: h.yearly.map((y) => y.total * 100), backgroundColor: series(1) },
          { label: "Price only", data: h.yearly.map((y) => y.price * 100), backgroundColor: series(2) },
        ],
      },
      options: o,
    });

    // drawdown
    const xs = h.dates.map((d) => new Date(d + "T12:00:00").getTime());
    const o2 = baseOptions();
    o2.parsing = false;
    o2.scales.x = { ...o2.scales.x, type: "time", time: { tooltipFormat: "MMM d, yyyy" } };
    o2.scales.y.max = 0;
    o2.scales.y.ticks.callback = (v) => nf(0).format(v) + "%";
    o2.plugins.tooltip.callbacks = { label: (c) => ` Below peak: ${nf(2).format(c.parsed.y)}%` };
    makeChart("dd-chart", {
      type: "line",
      data: { datasets: [{ label: "Drawdown", data: xs.map((x, i) => ({ x, y: h.drawdown[i] * 100 })), borderColor: css("--down"), borderWidth: 1.5, pointRadius: 0, pointHoverRadius: 4, fill: { target: "origin", below: hexA(css("--down"), 0.14) } }] },
      options: o2,
    });
    $("#dd-label").textContent = `Now ${pct(st.current_drawdown, 1)} from peak`;

    // rolling 1y
    const o3 = baseOptions();
    o3.parsing = false;
    o3.scales.x = { ...o3.scales.x, type: "time", time: { tooltipFormat: "MMM d, yyyy" } };
    o3.scales.y.ticks.callback = (v) => nf(0).format(v) + "%";
    o3.scales.y.grid.color = (c) => (c.tick.value === 0 ? css("--border") : css("--grid"));
    o3.plugins.tooltip.callbacks = { label: (c) => ` Trailing 1-yr: ${(c.parsed.y > 0 ? "+" : "") + nf(2).format(c.parsed.y)}%` };
    const roll = xs.map((x, i) => ({ x, y: h.rolling_1y[i] == null ? null : h.rolling_1y[i] * 100 })).filter((p) => p.y != null);
    makeChart("roll-chart", {
      type: "line",
      data: { datasets: [{ label: "Rolling 1Y", data: roll, borderColor: series(1), borderWidth: 2, pointRadius: 0, pointHoverRadius: 4, fill: { target: "origin", above: hexA(css("--up"), 0.1), below: hexA(css("--down"), 0.12) } }] },
      options: o3,
    });
    const neg = roll.filter((p) => p.y < 0).length;
    $("#roll-foot").textContent = `If you'd bought on any day and held a year, you'd have lost money ${nf(0).format((neg / roll.length) * 100)}% of the time. Best: ${pct(Math.max(...roll.map((p) => p.y)) / 100, 1)} · worst: ${pct(Math.min(...roll.map((p) => p.y)) / 100, 1)}.`;

    // distributions
    const o4 = baseOptions();
    o4.scales.y.ticks.callback = (v) => "$" + nf(2).format(v);
    o4.plugins.tooltip.callbacks = { label: (c) => ` $${nf(4).format(c.parsed.y)} per unit` };
    o4.datasets = { bar: { borderRadius: 4, borderSkipped: "start" } };
    makeChart("dist-chart", {
      type: "bar",
      data: { labels: h.distributions.map((d) => fmtDate(d.date, { month: "short", year: "2-digit" })), datasets: [{ label: "Distribution", data: h.distributions.map((d) => d.amount), backgroundColor: series(1) }] },
      options: o4,
    });
    const byY = h.distributions_by_year;
    $("#dist-label").textContent = `${h.distributions.length} payments · quarterly`;
    $("#dist-foot").textContent = `Per-unit totals by year: ${byY.map((y) => `${y.year} $${nf(3).format(y.amount)}`).join(" · ")}`;
    $("#dist-table").innerHTML = `<thead><tr><th>Ex-date</th><th class="r">Amount</th><th class="r">Price on ex-date</th><th class="r">Payment yield</th></tr></thead><tbody>` +
      [...h.distributions].reverse().map((d) => `<tr><td>${fmtDate(d.date)}</td><td class="r num">$${nf(4).format(d.amount)}</td><td class="r num">${money(d.price)}</td><td class="r num">${pct(d.amount / d.price, 2, false)}</td></tr>`).join("") + "</tbody>";

    renderHeatmap();
  }

  function renderHeatmap() {
    const h = S.hist;
    const yearsMap = {};
    h.monthly.forEach((m) => { (yearsMap[m.y] ||= {})[m.m] = m.ret; });
    const totals = Object.fromEntries(h.yearly.map((y) => [y.year, y]));
    const pos = css("--pos"), neg = css("--neg");
    const cell = (v, bold) => {
      if (v == null) return `<td></td>`;
      const a = Math.min(1, Math.abs(v) / 0.08) * 0.85 + 0.08;
      const bg = `hsl(${v >= 0 ? pos : neg} / ${a.toFixed(2)})`;
      const ink = a > 0.5 ? "#fff" : "var(--text)";
      return `<td class="${bold ? "tot" : ""}" style="background:${bg};color:${ink}" title="${pct(v)}">${(v > 0 ? "+" : "") + nf(1).format(v * 100)}</td>`;
    };
    const years = Object.keys(yearsMap).sort().reverse();
    $("#heatmap").innerHTML = `<table class="heat"><thead><tr><th></th>${MONTHS.map((m) => `<th>${m}</th>`).join("")}<th>Year</th></tr></thead><tbody>` +
      years.map((y) => `<tr><td class="yr">${y}${totals[y]?.partial ? "*" : ""}</td>${MONTHS.map((_, i) => cell(yearsMap[y][i + 1])).join("")}${cell(totals[y]?.total, true)}</tr>`).join("") +
      `</tbody></table><div class="legend" style="padding:12px 0 0"><span><i class="box" style="background:hsl(${pos} / .8)"></i>Gain</span><span><i class="box" style="background:hsl(${neg} / .8)"></i>Loss</span><span class="muted">Deeper colour = bigger move (saturates at ±8%). * partial year.</span></div>`;
  }

  // ------------------------------------------------------------ holdings view
  let holdingsDrawn = false;
  function renderHoldingsView() {
    const h = S.holdings; if (!h) return;
    if (!holdingsDrawn) {
      holdingsDrawn = true;
      const c = h.concentration;
      $("#conc-tiles").innerHTML = [
        ["Companies", nf(0).format(h.count), `in ${h.countries.length} countries`],
        ["Top 10 weight", nf(1).format(c.top10) + "%", "of the whole fund"],
        ["Top 100 weight", nf(1).format(c.top100) + "%", `top 25: ${nf(1).format(c.top25)}%`],
        ["Effective holdings", nf(0).format(c.effective_n), "equal-weight equivalent (1 / HHI)"],
      ].map(([k, v, s]) => `<div class="tile"><div class="k">${k}</div><div class="v num">${v}</div><div class="s">${esc(s)}</div></div>`).join("");

      const bars = (el, rows, filterKey) => {
        const max = rows[0]?.weight || 1;
        $(el).innerHTML = rows.map((r) => `<div class="hbar button" data-filter="${filterKey}" data-value="${esc(r.name)}" role="button" tabindex="0" title="Show ${esc(r.name)} holdings"><div class="lbl">${esc(r.name)}</div><div class="track"><div class="bar" style="width:${(r.weight / max) * 100}%"></div></div><div class="val">${nf(1).format(r.weight)}%</div></div>`).join("");
      };
      bars("#sectors", h.sectors, "sector");
      const topC = h.countries.slice(0, 14);
      const rest = h.countries.slice(14).reduce((a, x) => a + x.weight, 0);
      bars("#countries", rest ? [...topC, { name: `Other (${h.countries.length - 14})`, weight: rest }] : topC, "country");
      $("#countries .hbar:last-child").removeAttribute("data-filter");
      bars("#currencies", h.currencies.slice(0, 12), "");

      const sel = (id, rows) => { $(id).innerHTML += rows.map((r) => `<option>${esc(r.name)}</option>`).join(""); };
      sel("#h-sector", [...h.sectors].sort((a, b) => a.name.localeCompare(b.name)));
      sel("#h-country", [...h.countries].sort((a, b) => a.name.localeCompare(b.name)));
      $("#h-asof").textContent = `iShares holdings file · ${h.as_of}`;
      renderHoldingsTable();
      loadChanges();
    }
    renderFunds();
  }

  document.addEventListener("click", (e) => {
    const f = e.target.closest("[data-filter]");
    if (!f || !f.dataset.filter) return;
    S.hFilter[f.dataset.filter] = f.dataset.value;
    $("#h-" + f.dataset.filter).value = f.dataset.value;
    S.hPage = 0;
    renderHoldingsTable();
    $("#h-table").closest(".card").scrollIntoView({ behavior: "smooth" });
  });

  // [key, label, classes] — "hide-sm" columns are dropped on phones
  const H_COLS = [
    ["rank", "#", "r hide-sm"], ["display", "Company", ""], ["ticker", "Ticker", ""], ["sector", "Sector", "hide-sm"],
    ["country", "Country", "hide-sm"], ["weight", "Weight", "r"], ["market_value", "XEQT holds", "r hide-sm"], ["mine", "Your share", "r"],
  ];
  function renderHoldingsTable() {
    const h = S.holdings; if (!h) return;
    const { q, sector, country } = S.hFilter;
    const ql = q.toLowerCase();
    let rows = h.companies.filter((c) =>
      (!sector || c.sector === sector) && (!country || c.country === country) &&
      (!ql || c.display.toLowerCase().includes(ql) || c.name.toLowerCase().includes(ql) || c.ticker.toLowerCase() === ql || c.ticker.toLowerCase().startsWith(ql)));
    const { key, dir } = S.hSort;
    const k = key === "mine" ? "weight" : key;
    rows.sort((a, b) => (typeof a[k] === "string" ? a[k].localeCompare(b[k]) : a[k] - b[k]) * dir);
    const per = 50, pages = Math.max(1, Math.ceil(rows.length / per));
    S.hPage = Math.min(S.hPage, pages - 1);
    const pageRows = rows.slice(S.hPage * per, S.hPage * per + per);
    const filteredWeight = rows.reduce((a, c) => a + c.weight, 0);
    const maxW = h.companies[0].weight;
    const val = positionValue();

    $("#h-count").textContent = `${nf(0).format(rows.length)} companies · ${nf(2).format(filteredWeight)}% of XEQT`;
    $("#h-table").innerHTML = `<thead><tr>${H_COLS.map(([k, l, c]) => `<th class="sortable ${c}" data-k="${k}" aria-sort="${S.hSort.key === k ? (dir > 0 ? "ascending" : "descending") : "none"}" tabindex="0">${l === "Your share" ? (val ? "Your share" : "Per $10k") : l}</th>`).join("")}</tr></thead><tbody>` +
      (pageRows.length ? pageRows.map((c) => `<tr class="${c.yahoo ? "click" : ""}" ${c.yahoo ? `data-yahoo="${esc(c.yahoo)}" tabindex="0"` : ""}>
        <td class="r num muted hide-sm">${c.rank}</td>
        <td><b style="font-weight:600">${esc(c.display)}</b></td>
        <td class="tk">${esc(c.ticker)}</td>
        <td class="hide-sm">${esc(c.sector)}</td>
        <td class="hide-sm">${esc(c.country)}</td>
        <td class="r num"><span class="wbar" style="width:${Math.max(1, (c.weight / maxW) * 60)}px"></span>${nf(c.weight < 0.01 ? 4 : 2).format(c.weight)}%</td>
        <td class="r num hide-sm">${big(c.market_value)}</td>
        <td class="r num">${money(((val || 10000) * c.weight) / 100, c.weight * (val || 10000) / 100 < 10 ? 2 : 0)}</td>
      </tr>`).join("") : `<tr><td colspan="8" class="empty">No holdings match.</td></tr>`) + "</tbody>";

    $("#h-pager").innerHTML = `<span>Page ${S.hPage + 1} of ${pages}</span><div class="seg"><button data-p="first" ${S.hPage === 0 ? "disabled" : ""}>« First</button><button data-p="prev" ${S.hPage === 0 ? "disabled" : ""}>‹ Prev</button><button data-p="next" ${S.hPage >= pages - 1 ? "disabled" : ""}>Next ›</button><button data-p="last" ${S.hPage >= pages - 1 ? "disabled" : ""}>Last »</button></div>`;
    S.hPages = pages;
  }
  $("#h-table").addEventListener("click", (e) => {
    const th = e.target.closest("th.sortable"); if (!th) return;
    const k = th.dataset.k;
    S.hSort = { key: k, dir: S.hSort.key === k ? -S.hSort.dir : (["display", "ticker", "sector", "country", "rank"].includes(k) ? 1 : -1) };
    renderHoldingsTable();
  });
  $("#h-pager").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-p]"); if (!b || b.disabled) return;
    S.hPage = { first: 0, prev: S.hPage - 1, next: S.hPage + 1, last: S.hPages - 1 }[b.dataset.p];
    renderHoldingsTable();
  });
  let searchT;
  $("#h-search").addEventListener("input", (e) => { clearTimeout(searchT); searchT = setTimeout(() => { S.hFilter.q = e.target.value.trim(); S.hPage = 0; renderHoldingsTable(); }, 150); });
  $("#h-sector").addEventListener("change", (e) => { S.hFilter.sector = e.target.value; S.hPage = 0; renderHoldingsTable(); });
  $("#h-country").addEventListener("change", (e) => { S.hFilter.country = e.target.value; S.hPage = 0; renderHoldingsTable(); });

  function sparkSvg(vals) {
    const v = vals.filter((x) => x != null); if (v.length < 2) return "";
    const lo = Math.min(...v), hi = Math.max(...v), w = 110, h = 28;
    const pts = v.map((y, i) => `${((i / (v.length - 1)) * w).toFixed(1)},${(h - 3 - ((y - lo) / (hi - lo || 1)) * (h - 6)).toFixed(1)}`).join(" ");
    const col = v[v.length - 1] >= v[0] ? "var(--up)" : "var(--down)";
    return `<svg class="spark" viewBox="0 0 ${w} ${h}" aria-hidden="true"><polyline fill="none" stroke="${col}" stroke-width="1.5" points="${pts}"/></svg>`;
  }
  async function renderFunds() {
    const el = $("#funds-table");
    if (!S.funds) {
      el.innerHTML = `<tbody><tr><td><div class="skeleton" style="height:120px"></div></td></tr></tbody>`;
      try { S.funds = await api("/api/funds"); } catch (e) { el.innerHTML = `<tbody><tr><td class="error">${esc(e.message)}</td></tr></tbody>`; return; }
    }
    const w = Object.fromEntries(S.holdings.funds.map((f) => [f.ticker, f]));
    const mv = Object.fromEntries((S.movers?.funds || []).map((f) => [f.ticker, f]));
    const td = (v, extra = "") => `<td class="r num ${cls(v)} ${extra}">${pct(v, 1)}</td>`;
    el.innerHTML = `<thead><tr><th>Fund</th><th>Exposure</th><th class="r">Weight in XEQT</th><th class="r">Last session</th><th class="r hide-sm">1M</th><th class="r hide-sm">3M</th><th class="r">YTD</th><th class="r">1Y</th><th class="r hide-sm">3Y</th><th class="hide-sm">6 months</th></tr></thead><tbody>` +
      S.funds.map((f) => `<tr><td class="tk">${esc(f.ticker)}</td><td>${esc(f.label)}<div class="muted hide-sm" style="font-size:11.5px">${esc(w[f.ticker]?.name || "")}</div></td>
        <td class="r num"><b>${nf(2).format(w[f.ticker]?.weight ?? 0)}%</b></td>${td(mv[f.ticker]?.change)}${td(f.r1m, "hide-sm")}${td(f.r3m, "hide-sm")}${td(f.ytd)}${td(f.r1y)}${td(f.r3y, "hide-sm")}<td class="hide-sm">${sparkSvg(f.spark)}</td></tr>`).join("") +
      `</tbody>`;
  }

  async function loadChanges() {
    try {
      const c = await api("/api/holdings/changes");
      if (!c.available) {
        $("#changes-label").textContent = "Builds up over time";
        $("#changes").innerHTML = `<div class="muted" style="font-size:13px">The tracker saves a snapshot each time iShares publishes a new holdings file (snapshot so far: ${c.snapshots.map((s) => fmtDate(s)).join(", ") || "none"}). Once there are two, this card shows which companies were added, dropped, or changed weight the most.</div>`;
        return;
      }
      $("#changes-label").textContent = `${fmtDate(c.from)} → ${fmtDate(c.to)}`;
      const list = (title, rows, fmt) => `<div><div class="ctl-label" style="margin-bottom:8px">${title}</div>${rows.length ? `<table><tbody>${rows.map((r) => `<tr><td>${esc(r.name)}</td><td class="r num ${cls(r.delta)}">${fmt(r)}</td></tr>`).join("")}</tbody></table>` : `<div class="muted">None</div>`}</div>`;
      $("#changes").innerHTML = `<div class="grid g-3">${list("Biggest weight changes", c.moves, (r) => `${r.delta > 0 ? "+" : ""}${nf(3).format(r.delta)} pts`)}${list("Added", c.added, (r) => nf(3).format(r.new) + "%")}${list("Removed", c.removed, (r) => nf(3).format(r.old) + "%")}</div>`;
    } catch (e) { errBox($("#changes"), e); }
  }

  // ------------------------------------------------------------ news
  function newsItem(it) {
    const tags = (it.holdings || []).map((h) => `<button class="htag" ${h.yahoo ? `data-yahoo="${esc(h.yahoo)}"` : ""} title="${esc(h.display)} is ${nf(2).format(h.weight)}% of XEQT"><b>${esc(h.ticker)}</b>${nf(2).format(h.weight)}%</button>`).join("");
    return `<article class="news-item"><div><h3><a href="${esc(it.link)}" target="_blank" rel="noopener noreferrer">${esc(it.title)}</a></h3>
      <div class="news-meta"><span class="src">${esc(it.source)}</span><span>${ago(it.published)}</span>${tags}</div></div>
      ${it.exposure > 0 ? `<span class="exposure" title="Share of XEQT in companies named">${nf(2).format(it.exposure)}% of XEQT</span>` : "<span></span>"}</article>`;
  }
  async function loadNews(topic) {
    S.newsTopic = topic;
    $$("#news-seg button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.t === topic)));
    const el = $("#news-list");
    if (!S.newsCache[topic]) {
      el.innerHTML = `<div class="card-body"><div class="skeleton" style="height:300px"></div></div>`;
      try { S.newsCache[topic] = await api("/api/news?topic=" + topic); } catch (e) { errBox(el, e); return; }
    }
    if (S.newsTopic !== topic) return;
    const only = $("#news-only").checked;
    const items = S.newsCache[topic].items.filter((i) => !only || i.holdings.length);
    el.innerHTML = items.length ? items.map(newsItem).join("") : `<div class="empty">No headlines${only ? " naming a holding" : ""} right now.</div>`;
  }
  $("#news-seg").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) loadNews(b.dataset.t); });
  $("#news-only").addEventListener("change", () => loadNews(S.newsTopic));

  async function loadNewsPreview() {
    const el = $("#news-preview");
    try {
      S.newsCache.xeqt ||= await api("/api/news?topic=xeqt");
      el.innerHTML = S.newsCache.xeqt.items.slice(0, 6).map(newsItem).join("") || `<div class="empty">No recent headlines.</div>`;
    } catch (e) { errBox(el, e); }
  }

  // ------------------------------------------------------------ company drawer
  document.addEventListener("click", (e) => {
    const t = e.target.closest("[data-yahoo]");
    if (t && t.dataset.yahoo && !e.target.closest("a")) openCompany(t.dataset.yahoo);
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeDrawer();
    if ((e.key === "Enter" || e.key === " ") && e.target.matches("[data-yahoo],[data-filter],th.sortable")) { e.preventDefault(); e.target.click(); }
  });
  $("#d-close").addEventListener("click", closeDrawer);
  $("#backdrop").addEventListener("click", closeDrawer);
  let lastFocus = null;
  function closeDrawer() {
    if (!$("#drawer").classList.contains("open")) return;
    $("#drawer").classList.remove("open"); $("#backdrop").classList.remove("open");
    $("#drawer").setAttribute("aria-hidden", "true");
    S.drawerData = null;
    lastFocus?.focus?.();
  }
  async function openCompany(yahoo) {
    lastFocus = document.activeElement;
    const local = S.holdings?.companies.find((c) => c.yahoo === yahoo);
    $("#d-eyebrow").textContent = local ? `${local.ticker} · ${local.exchange}` : yahoo;
    $("#d-title").textContent = local?.display || yahoo;
    $("#d-body").innerHTML = `<section><div class="skeleton" style="height:260px"></div></section>`;
    $("#drawer").classList.add("open"); $("#backdrop").classList.add("open");
    $("#drawer").setAttribute("aria-hidden", "false");
    $("#d-close").focus();
    try {
      const d = await api("/api/company/" + encodeURIComponent(yahoo));
      S.drawerData = d;
      renderDrawer(d);
    } catch (e) { errBox($("#d-body"), e); }
  }
  function renderDrawer(d) {
    const i = d.info, h = d.holding;
    const px = i.currentPrice ?? i.regularMarketPrice;
    const chg = i.regularMarketChangePercent != null ? i.regularMarketChangePercent / 100 : (px && i.previousClose ? px / i.previousClose - 1 : null);
    const cur = i.currency || h?.currency || "";
    if (i.longName) $("#d-title").textContent = i.longName;
    const val = positionValue();
    const fact = (k, v) => `<div><div class="k">${k}</div><div class="v num">${v ?? "—"}</div></div>`;
    const n2 = (v) => (v == null ? "—" : nf(2).format(v));
    const hist = d.history.close.filter((v) => v != null);
    const r1y = hist.length > 1 ? hist[hist.length - 1] / hist[0] - 1 : null;
    $("#d-body").innerHTML = `
      <section>
        <div style="display:flex;align-items:baseline;gap:12px;flex-wrap:wrap">
          <span style="font-size:30px;font-weight:800;letter-spacing:-0.03em;color:var(--brand-ink)" class="num">${px != null ? nf(2).format(px) : "—"}</span>
          <span class="mono muted">${esc(cur)}</span>
          <span class="num ${cls(chg)}" style="font-weight:700">${arrow(chg)}${pct(chg)} today</span>
          <span class="num ${cls(r1y)} muted" style="font-size:12.5px">1 yr: <span class="${cls(r1y)}">${pct(r1y, 1)}</span></span>
        </div>
        <div class="muted" style="font-size:12.5px;margin-top:4px">${esc([i.sector || h?.sector, i.industry, i.country || h?.country].filter(Boolean).join(" · "))}</div>
        <div class="chart-wrap xs" style="padding:12px 0 0"><canvas id="co-chart" role="img" aria-label="One-year price chart"></canvas></div>
      </section>
      ${h ? `<section style="background:var(--surface-2)">
        <div class="ctl-label" style="margin-bottom:10px">Inside XEQT</div>
        <div class="facts">
          ${fact("Weight", nf(h.weight < 0.01 ? 4 : 3).format(h.weight) + "%")}
          ${fact("Rank", `#${nf(0).format(h.rank)} of ${nf(0).format(S.holdings.count)}`)}
          ${fact("XEQT holds", big(h.market_value))}
          ${fact(val ? "Your share" : "Per $10k in XEQT", money(((val || 10000) * h.weight) / 100))}
          ${fact("Shares held", nf(0).format(h.shares))}
          ${fact("Sector weight", pctOfSector(h))}
        </div>
      </section>` : ""}
      <section>
        <div class="ctl-label" style="margin-bottom:10px">Key figures</div>
        <div class="facts">
          ${fact("Market cap", i.marketCap ? big(i.marketCap).replace("$", "") + " " + esc(cur) : "—")}
          ${fact("P/E (trailing)", n2(i.trailingPE))}
          ${fact("P/E (forward)", n2(i.forwardPE))}
          ${fact("Price / book", n2(i.priceToBook))}
          ${fact("Dividend yield", i.dividendYield != null ? nf(2).format(i.dividendYield) + "%" : "—")}
          ${fact("Beta", n2(i.beta))}
          ${fact("52-wk range", i.fiftyTwoWeekLow != null ? `${n2(i.fiftyTwoWeekLow)}–${n2(i.fiftyTwoWeekHigh)}` : "—")}
          ${fact("Profit margin", i.profitMargins != null ? pct(i.profitMargins, 1, false) : "—")}
          ${fact("Revenue growth", i.revenueGrowth != null ? `<span class="${cls(i.revenueGrowth)}">${pct(i.revenueGrowth, 1)}</span>` : "—")}
          ${fact("Return on equity", i.returnOnEquity != null ? pct(i.returnOnEquity, 1, false) : "—")}
          ${fact("Analysts", i.recommendationKey ? `${esc(i.recommendationKey.replace("_", " "))}${i.numberOfAnalystOpinions ? ` <small class="muted">(${i.numberOfAnalystOpinions})</small>` : ""}` : "—")}
          ${fact("Mean target", i.targetMeanPrice != null ? n2(i.targetMeanPrice) : "—")}
        </div>
      </section>
      ${i.longBusinessSummary ? `<section><div class="ctl-label" style="margin-bottom:8px">About</div><div class="summary-text clamp" id="d-sum">${esc(i.longBusinessSummary)}</div><button class="link-btn" id="d-more" style="margin-top:6px">Read more</button>${i.website ? ` · <a href="${esc(i.website)}" target="_blank" rel="noopener noreferrer" style="font-size:12.5px">${esc(i.website.replace(/^https?:\/\//, ""))}</a>` : ""}</section>` : ""}
      <section style="padding:0"><div class="ctl-label" style="padding:16px 22px 4px">Recent news</div>
        <div class="news-list">${d.news.length ? d.news.map((n) => newsItem({ ...n, holdings: [], exposure: 0 })).join("") : `<div class="empty">No recent headlines.</div>`}</div>
      </section>`;
    $("#d-more")?.addEventListener("click", (e) => { $("#d-sum").classList.toggle("clamp"); e.target.textContent = $("#d-sum").classList.contains("clamp") ? "Read more" : "Show less"; });
    renderDrawerChart(d);
  }
  function pctOfSector(h) {
    const s = S.holdings.sectors.find((x) => x.name === h.sector);
    return s ? nf(1).format((h.weight / s.weight) * 100) + "% of " + esc(h.sector) : "—";
  }
  function renderDrawerChart(d) {
    if (!document.getElementById("co-chart") || !d.history.dates.length) return;
    const xs = d.history.dates.map((x) => new Date(x + "T12:00:00").getTime());
    const o = baseOptions();
    o.parsing = false;
    o.scales.x = { ...o.scales.x, type: "time", time: { tooltipFormat: "MMM d, yyyy" } };
    o.scales.y.ticks.callback = (v) => nf(v < 10 ? 2 : 0).format(v);
    o.plugins.tooltip.callbacks = { label: (c) => ` ${nf(2).format(c.parsed.y)} ${d.info.currency || ""}` };
    makeChart("co-chart", { type: "line", data: { datasets: [{ data: xs.map((x, i) => ({ x, y: d.history.close[i] })), borderColor: series(1), borderWidth: 2, pointRadius: 0, pointHoverRadius: 4, fill: { target: "start", above: hexA(series(1), 0.07) } }] }, options: o });
  }

  // ------------------------------------------------------------ forecast
  // Lognormal model: price at t years = P0 · exp(m·t + z·σ·√t), with m the log price drift
  // and σ the annual volatility. Bear / base / bull are the 10th / 50th / 90th percentiles.
  const FC_HORIZONS = [3, 6, 12, 24, 36, 60];
  const Z = { p10: -1.2816, p25: -0.6745, p75: 0.6745, p90: 1.2816 };
  const FC = { preset: "longrun", ret: null, vol: null, months: 60 };
  const normCdf = (x) => {
    // Abramowitz & Stegun 7.1.26
    const t = 1 / (1 + 0.3275911 * Math.abs(x) / Math.SQRT2);
    const erf = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(x * x) / 2);
    return x >= 0 ? (1 + erf) / 2 : (1 - erf) / 2;
  };
  const fcPresets = () => [
    { id: "conservative", label: "Conservative 5%", ret: 5 },
    { id: "longrun", label: "Long-run 7%", ret: 7 },
    { id: "history", label: `XEQT history ${nf(1).format(S.hist.stats.cagr * 100)}%`, ret: +(S.hist.stats.cagr * 100).toFixed(1) },
  ];
  function fcInputs() {
    const h = S.hist;
    const p0 = S.summary?.regularMarketPrice ?? h.close[h.close.length - 1];
    const y = S.summary?.yield ?? 0.016;
    const g = FC.ret / 100;                       // expected total return / yr (geometric)
    const gPrice = (1 + g) / (1 + y) - 1;         // distributions come out of the price
    return { p0, y, g, m: Math.log(1 + gPrice), sigma: FC.vol / 100 };
  }
  const fcAt = ({ p0, m, sigma }, years, z) => p0 * Math.exp(m * years + z * sigma * Math.sqrt(years));

  let fcReady = false;
  function renderForecast() {
    const h = S.hist; if (!h) return;
    if (!fcReady) {
      fcReady = true;
      FC.vol = +(h.stats.volatility * 100).toFixed(1);
      FC.ret = fcPresets().find((p) => p.id === FC.preset).ret;
      $("#fc-vol").value = FC.vol;
      $("#fc-ret").value = FC.ret;
      $("#fc-preset").addEventListener("click", (e) => {
        const b = e.target.closest("button"); if (!b) return;
        FC.preset = b.dataset.p;
        FC.ret = fcPresets().find((p) => p.id === FC.preset).ret;
        $("#fc-ret").value = FC.ret;
        renderForecast();
      });
      $("#fc-ret").addEventListener("input", (e) => {
        const v = parseFloat(e.target.value); if (!isFinite(v)) return;
        FC.ret = v; FC.preset = fcPresets().find((p) => p.ret === v)?.id || "custom";
        renderForecast();
      });
      $("#fc-vol").addEventListener("input", (e) => {
        const v = parseFloat(e.target.value); if (!isFinite(v) || v <= 0) return;
        FC.vol = v; renderForecast();
      });
      $("#fc-h").addEventListener("click", (e) => {
        const b = e.target.closest("button"); if (!b) return;
        FC.months = +b.dataset.m;
        $$("#fc-h button").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
        renderForecast();
      });
    }
    $("#fc-preset").innerHTML = fcPresets().map((p) => `<button data-p="${p.id}" aria-pressed="${FC.preset === p.id}">${p.label}</button>`).join("");

    const inp = fcInputs();
    const today = new Date(h.dates[h.dates.length - 1] + "T12:00:00");
    const addMonths = (d, n) => { const x = new Date(d); x.setMonth(x.getMonth() + n); return x; };

    // one shared x grid (history then future) so the tooltip can line series up by index
    const backStart = addMonths(today, -Math.max(6, FC.months)).toISOString().slice(0, 10);
    const hi0 = h.dates.findIndex((d) => d >= backStart);
    const histX = h.dates.slice(hi0).map((d) => new Date(d + "T12:00:00").getTime());
    const histY = h.close.slice(hi0);
    histY[histY.length - 1] = inp.p0;
    const end = addMonths(today, FC.months).getTime();
    const step = (end - today.getTime()) / 120;
    const futX = Array.from({ length: 120 }, (_, i) => today.getTime() + step * (i + 1));
    const xs = [...histX, ...futX];
    const nH = histX.length;
    const line = (z) => xs.map((x, i) => {
      if (i < nH - 1) return { x, y: null };
      return { x, y: fcAt(inp, (x - today.getTime()) / (365.25 * 864e5), z) };
    });
    const hist = xs.map((x, i) => ({ x, y: i < nH ? histY[i] : null }));
    const band = hexA(series(1), 0.12);

    const o = baseOptions();
    o.parsing = false;
    o.scales.x = { ...o.scales.x, type: "time", time: { tooltipFormat: "MMM d, yyyy" } };
    o.scales.y.ticks.callback = (v) => "$" + nf(0).format(v);
    o.plugins.tooltip.filter = (c) => c.parsed.y != null && !c.dataset.hideTip;
    o.plugins.tooltip.itemSort = (a, b) => b.parsed.y - a.parsed.y;
    o.plugins.tooltip.callbacks = { label: (c) => ` ${c.dataset.label.padEnd(8)} ${money(c.parsed.y)}` };
    const lw = { pointRadius: 0, pointHoverRadius: 4, borderWidth: 2, spanGaps: false };
    makeChart("fc-chart", {
      type: "line",
      data: {
        datasets: [
          { label: "Bullish", data: line(Z.p90), borderColor: css("--up"), backgroundColor: css("--up"), borderDash: [6, 4], ...lw },
          { label: "p75", data: line(Z.p75), borderWidth: 0, pointRadius: 0, pointHoverRadius: 0, hideTip: true },
          { label: "p25", data: line(Z.p25), borderWidth: 0, pointRadius: 0, pointHoverRadius: 0, hideTip: true, fill: { target: 1, above: band, below: band } },
          { label: "Bearish", data: line(Z.p10), borderColor: css("--down"), backgroundColor: css("--down"), borderDash: [6, 4], ...lw, fill: { target: 0, above: hexA(series(1), 0.05), below: hexA(series(1), 0.05) } },
          { label: "Base", data: line(0), borderColor: series(1), backgroundColor: series(1), ...lw },
          { label: "Actual", data: hist, borderColor: css("--muted"), backgroundColor: css("--muted"), ...lw, borderWidth: 1.5 },
        ],
      },
      options: o,
    });
    $("#fc-label").textContent = `From ${money(inp.p0)} · ${nf(1).format(FC.ret)}% / yr expected · ${nf(1).format(FC.vol)}% volatility`;

    // table
    const val = positionValue();
    const units = val ? parseFloat(S.position.units) : null;
    const cell = (p) => {
      const ch = p / inp.p0 - 1;
      return `<td class="r fc-cell num"><b>${money(p)}</b><small class="${cls(ch)}">${pct(ch, 1)}</small>${units ? `<small class="muted" style="display:block">yours ${money(units * p, 0)}</small>` : ""}</td>`;
    };
    $("#fc-table").innerHTML = `<thead><tr><th>Horizon</th><th class="hide-sm">Target date</th><th class="r"><span class="scen down">▼ Bearish</span></th><th class="r"><span class="scen">● Base</span></th><th class="r"><span class="scen up">▲ Bullish</span></th><th class="r">Chance below today</th><th class="r hide-sm">$10k with distributions · base</th></tr></thead><tbody>` +
      FC_HORIZONS.map((mo) => {
        const t = mo / 12;
        const pBelow = normCdf((0 - inp.m * t) / (inp.sigma * Math.sqrt(t)));
        const tr10k = 10000 * Math.pow(1 + inp.g, t);
        return `<tr class="${mo === FC.months ? "fc-sel" : ""}"><td><b>${mo < 12 ? mo + " months" : mo / 12 + (mo === 12 ? " year" : " years")}</b></td>
          <td class="muted hide-sm">${fmtDate(addMonths(today, mo).toISOString().slice(0, 10), { month: "short", year: "numeric" })}</td>
          ${cell(fcAt(inp, t, Z.p10))}${cell(fcAt(inp, t, 0))}${cell(fcAt(inp, t, Z.p90))}
          <td class="r num">${nf(0).format(pBelow * 100)}%</td>
          <td class="r num hide-sm">${money(tr10k, 0)}</td></tr>`;
      }).join("") + "</tbody>";
    $("#fc-table-label").textContent = "Unit price, CAD";
    $("#fc-foot").innerHTML = `Prices exclude distributions, which have added about ${pct(inp.y, 1, false)} a year on top. The last column assumes they're reinvested. In this model there's a 1-in-10 chance of finishing below the bearish figure and a 1-in-10 chance of finishing above the bullish one.`;

    $("#fc-method").innerHTML = `
      <p style="margin-top:0"><b>This is a range of plausible outcomes, not a prediction.</b> Nobody can forecast where markets go. What the range does well is show how wide outcomes are over short periods and how they narrow as a share of the starting price over long ones.</p>
      <p><b>Model.</b> Prices are assumed to follow a lognormal random walk, the standard textbook model for stock prices. Two inputs drive everything. The first is the <b>expected return</b>: ${nf(1).format(FC.ret)}% a year total, or ${pct(Math.exp(inp.m) - 1, 1, false)} after the ${pct(inp.y, 1, false)} distribution yield comes out of the price. The second is <b>volatility</b>: ${nf(1).format(FC.vol)}%, XEQT's measured annual volatility since ${fmtDate(h.stats.start, { month: "short", year: "numeric" })}. <b>Base</b> is the median outcome, and <b>bearish</b> and <b>bullish</b> are the 10th and 90th percentiles. The shaded band is the middle 50%.</p>
      <p><b>Choosing the return.</b> The default 7% is a typical long-run planning assumption for a globally diversified stock portfolio. XEQT's own history (${pct(h.stats.cagr, 1, false)} a year) covers an unusually strong stretch for stocks and is likely optimistic as a forward assumption. You can type any number.</p>
      <p style="margin-bottom:0"><b>What it misses.</b> Real markets crash more often than this model expects (XEQT fell ${pct(h.stats.max_drawdown, 0, false)} in five weeks in 2020). Volatility also clusters, and returns depend on valuations, interest rates and currency moves that the model ignores. Treat the bearish line as "a bad but ordinary stretch," not a worst case.</p>`;
  }

  // ------------------------------------------------------------ refresh + boot
  $("#refresh").addEventListener("click", async () => {
    const b = $("#refresh"); b.disabled = true; b.style.opacity = 0.5;
    try { await fetch("/api/refresh", { method: "POST" }); } catch { /* ignore */ }
    S.newsCache = {}; S.cmp = {}; S.funds = null; perfDrawn = false; holdingsDrawn = false;
    const keep = S.selected.map((x) => x.sym);
    if (keep.length) { try { Object.assign(S.cmp, await api("/api/compare?symbols=" + keep.join(","))); } catch { /* shown as missing */ } }
    await boot();
    const v = store.get("xeqt.view", "overview");
    if (v !== "overview") show(v);
    b.disabled = false; b.style.opacity = 1;
  });

  async function boot() {
    const [sum, hist, hold, bench] = await Promise.allSettled([api("/api/summary"), api("/api/history"), api("/api/holdings"), api("/api/benchmarks")]);
    if (sum.status === "fulfilled") S.summary = sum.value;
    if (hist.status === "fulfilled") S.hist = hist.value; else errBox($("#price-chart").parentElement, hist.reason);
    if (hold.status === "fulfilled") S.holdings = hold.value; else errBox($("#alloc"), hold.reason);
    if (bench.status === "fulfilled") S.benchmarks = bench.value;
    renderSummary();
    renderBenchPills();
    renderPriceChart();
    renderAllocation();
    loadNewsPreview();
    api("/api/movers").then((m) => { S.movers = m; renderMovers(); if (holdingsDrawn) renderFunds(); }).catch((e) => errBox($("#fund-contrib"), e));
  }

  S.range = store.get("xeqt.range", "MAX");
  $$("#range-seg button").forEach((x) => x.setAttribute("aria-pressed", String(x.dataset.r === S.range)));
  setMode("price");
  boot().then(() => {
    const fromHash = location.hash.slice(1);
    if (fromHash.startsWith("company=")) { openCompany(decodeURIComponent(fromHash.slice(8))); return; }
    const v = ["overview", "performance", "holdings", "forecast", "news"].includes(fromHash) ? fromHash : store.get("xeqt.view", "overview");
    if (v !== "overview") show(v);
  });
})();
