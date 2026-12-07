// ===== Poängmotor för nordisk aktiescreening =====
const Engine = (() => {
  const DEFAULTS = {
    METHOD: "M3", MIN_MCAP_SEK: 0, MAX_MCAP_SEK: 0, SMA_TREND: 90, SMA_CONFIRM_DAYS: 3, SMA_CONFIRM_BUFFER: 0.01,
    SMA_RISE: 0.01, RSI_LEN: 14, RSI_MODE: "mom12_1", SR_LOOKBACK: 250, PIVOT_K: 5, ATR_LEN: 14,
    DIST_K: 2.1, REPORT_LAG_Q: 45, REPORT_LAG_Y: 75, USE_REPORT_DATES: true, INSIDER_WINDOW_DAYS: 180,
    MACRO_PUB_LAG_MONTHS: 2, MACRO_PHASE: "auto", GRADE_CUTS: [2.0, 2.6, 3.2, 3.7], BUY_GRADE: 4, SELL_GRADE: 2,
    TRAIL_ATR: 3.0, LOWBETA_W: 0.20, PEAD_WINDOW: 63, MIN_HISTORY: 300,
    MARKET_FILTER: "halvera", MKT_SMA: 200, MKT_BREADTH_MIN: 0.40, MIN_TURNOVER_SEK: 1e6, BREAKOUT_VOL: 1.5,
    CAPITAL_SEK: 500000, RISK_PER_TRADE: 0.01, MAX_POSITIONS: 20, REPORT_WARN_DAYS: 7,
    TECH_W: { trend: 0.30, mom: 0.15, dist: 0.15, sr: 0.15, form: 0.15, candle: 0.10 },
    FUND_W: { growth: 0.3825, margin: 0.2975, insider: 0.17, pead: 0.15 },
    VAL_W: { evebit: 0.45, pe: 0.30, ps: 0.25 },
    METHODS: { M1: [0.25, 0.25, 0.25, 0.25], M2: [0.40, 0.20, 0.20, 0.20], M3: [0.25, 0.25, 0.25, 0.25] },
  };
  const PHASES = ["Goldilocks", "Reflation", "Stagflation", "Recession"];
  const SECTOR_TABLE = {
    "Teknik": [5, 3, 1, 3], "Sällanköp": [5, 3, 1, 2], "Kommunikation": [4, 3, 2, 3], "Industri": [4, 5, 2, 2],
    "Finans": [3, 4, 2, 2], "Fastigheter": [4, 2, 1, 3], "Råvaror": [3, 5, 3, 1], "Energi": [2, 5, 5, 1],
    "Hälsovård": [3, 2, 4, 5], "Dagligvaror": [2, 2, 4, 5], "Kraftförsörjning": [2, 2, 4, 5],
  };
  const YAHOO_SECTOR = {
    "Technology": "Teknik", "Consumer Cyclical": "Sällanköp", "Communication Services": "Kommunikation",
    "Industrials": "Industri", "Financial Services": "Finans", "Real Estate": "Fastigheter",
    "Basic Materials": "Råvaror", "Energy": "Energi", "Healthcare": "Hälsovård",
    "Consumer Defensive": "Dagligvaror", "Utilities": "Kraftförsörjning",
  };
  const BUYISH = new Set(["KÖP", "KÖP VID REKYL"]);

  // ---------- hjälpare
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  const mean = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN;
  const std = a => { const m = mean(a); return Math.sqrt(mean(a.map(x => (x - m) ** 2))); };
  const dnum = ds => Date.UTC(+ds.slice(0, 4), +ds.slice(5, 7) - 1, +ds.slice(8, 10)) / 864e5;
  const addDays = (ds, n) => new Date((dnum(ds) + n) * 864e5).toISOString().slice(0, 10);
  const monthIdx = ym => (+ym.slice(0, 4)) * 12 + (+ym.slice(5, 7)) - 1;
  function lastLE(arr, x) { let lo = 0, hi = arr.length - 1, r = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (arr[m] <= x) { r = m; lo = m + 1; } else hi = m - 1; } return r; }
  function pctRank(vals) { // andel med lägre värde, 0..1
    const idx = vals.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0]); const out = new Array(vals.length); const n = vals.length;
    let i = 0; while (i < n) { let j = i; while (j + 1 < n && idx[j + 1][0] === idx[i][0]) j++; const p = n > 1 ? ((i + j) / 2) / (n - 1) : 0.5; for (let t = i; t <= j; t++) out[idx[t][1]] = p; i = j + 1; }
    return out;
  }
  function sma(c, n) { const o = new Array(c.length).fill(NaN); let s = 0; for (let i = 0; i < c.length; i++) { s += c[i]; if (i >= n) s -= c[i - n]; if (i >= n - 1) o[i] = s / n; } return o; }
  function atr(h, l, c, n) { const tr = c.map((x, i) => i ? Math.max(h[i] - l[i], Math.abs(h[i] - c[i - 1]), Math.abs(l[i] - c[i - 1])) : h[i] - l[i]); return sma(tr, n); }
  function rsi(c, n) {
    const o = new Array(c.length).fill(NaN); let g = 0, l = 0;
    for (let i = 1; i < c.length; i++) { const d = c[i] - c[i - 1], up = Math.max(d, 0), dn = Math.max(-d, 0);
      if (i <= n) { g += up / n; l += dn / n; if (i === n) o[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l); }
      else { g = (g * (n - 1) + up) / n; l = (l * (n - 1) + dn) / n; o[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l); } }
    return o;
  }
  function pivots(h, l, K) {
    const hi = [], lo = [];
    for (let i = K; i < h.length - K; i++) { let isH = true, isL = true;
      for (let j = i - K; j <= i + K; j++) { if (j === i) continue; if (h[j] > h[i]) isH = false; if (l[j] < l[i]) isL = false; }
      if (isH) hi.push([i, h[i]]); if (isL) lo.push([i, l[i]]); }
    return { hi, lo };
  }
  const fmt = (x, d = 1) => (x == null || !isFinite(x)) ? "–" : (x < 0 ? "−" : "") + Math.abs(x).toFixed(d).replace(".", ",");

  // ---------- förbered data
  function prepare(data) {
    const D = data.dates, nD = D.length;
    const stocks = data.stocks.map(s => {
      const gi = s.di.map(d => s.s0 + d);
      return { ...s, gi, c: s.cl, sector: YAHOO_SECTOR[s.sec] || (SECTOR_TABLE[s.sec] ? s.sec : null) };
    });
    // likaviktat index (dagliga avkastningar på global tidsaxel)
    const sum = new Float64Array(nD), cnt = new Uint32Array(nD);
    for (const s of stocks) for (let k = 1; k < s.c.length; k++) { const r = s.c[k] / s.c[k - 1] - 1; if (isFinite(r) && Math.abs(r) < 0.5) { sum[s.gi[k]] += r; cnt[s.gi[k]]++; } }
    const idxRet = Array.from(sum, (x, i) => cnt[i] ? x / cnt[i] : 0);
    const cumIdx = [1]; for (let i = 1; i < nD; i++) cumIdx[i] = cumIdx[i - 1] * (1 + idxRet[i]);
    return { data, D, stocks, idxRet, cumIdx, indKey: null };
  }
  function indicators(ctx, cfg) {
    const key = [cfg.SMA_TREND, cfg.ATR_LEN, cfg.RSI_LEN, cfg.PIVOT_K].join("|");
    if (ctx.indKey === key) return;
    for (const s of ctx.stocks) {
      s.sma = sma(s.c, cfg.SMA_TREND); s.sma10 = sma(s.c, 10); s.atr = atr(s.h, s.l, s.c, cfg.ATR_LEN);
      s.rsi = rsi(s.c, cfg.RSI_LEN); s.piv = pivots(s.h, s.l, cfg.PIVOT_K);
    }
    ctx.indKey = key;
  }

  // ---------- makro
  function seriesSignal(ser, cutoffM) {
    if (!ser || !ser.obs || !ser.obs.length) return null;
    const isGrowth = /GY/.test(ser.id);
    const obs = ser.obs.filter(o => monthIdx(o[0]) <= cutoffM);
    if (obs.length < 80) return null;
    const lastM = monthIdx(obs[obs.length - 1][0]);
    const stale = cutoffM - lastM > 6;
    const byM = new Map(obs.map(o => [monthIdx(o[0]), o[1]]));
    const yoy = m => isGrowth ? byM.get(m) : (byM.has(m) && byM.has(m - 12) ? (byM.get(m) / byM.get(m - 12) - 1) * 100 : undefined);
    const avg3 = m => { const v = [yoy(m), yoy(m - 1), yoy(m - 2)]; return v.some(x => x === undefined) ? undefined : mean(v); };
    const chg = m => { const a = avg3(m), b = avg3(m - 3); return a === undefined || b === undefined ? undefined : a - b; };
    const hist = []; for (let m = lastM - 59; m <= lastM; m++) { const x = chg(m); if (x !== undefined) hist.push(x); }
    const now = chg(lastM); if (now === undefined || hist.length < 24) return null;
    const sd = std(hist) || 1;
    return { id: ser.id, z: now / sd, last: obs[obs.length - 1][0], stale };
  }
  function macroAt(ctx, ds, cfg) {
    const m = ctx.data.macro || {};
    const cutoffM = monthIdx(ds.slice(0, 7)) - cfg.MACRO_PUB_LAG_MONTHS;
    const sig = {}; for (const k of ["g_us", "g_se", "i_us", "i_se"]) sig[k] = seriesSignal(m[k], cutoffM);
    const use = ks => ks.map(k => sig[k]).filter(x => x && !x.stale);
    const g = use(["g_us", "g_se"]), i = use(["i_us", "i_se"]);
    let phase = null, gz = null, iz = null;
    if (g.length && i.length) { gz = mean(g.map(x => x.z)); iz = mean(i.map(x => x.z));
      phase = gz >= 0 ? (iz >= 0 ? 1 : 0) : (iz >= 0 ? 2 : 3); }
    if (cfg.MACRO_PHASE !== "auto") phase = PHASES.indexOf(cfg.MACRO_PHASE);
    return { phase, gz, iz, sig, manual: cfg.MACRO_PHASE !== "auto" };
  }

  // ---------- fundamenta (per bolag, per datum)
  function known(periods, ds, lag, cfg) {
    const key = lag + (cfg.USE_REPORT_DATES ? "r" : "s");
    return (periods || []).filter(p => { if (p._k !== key) { p._k = key; p._pub = cfg.USE_REPORT_DATES && p[4] ? p[4] : addDays(p[0], lag); } return p._pub <= ds; });
  }
  function ttm(s, ds, cfg) {
    const q = known(s.q, ds, cfg.REPORT_LAG_Q, cfg).filter(p => p[1] != null);
    if (q.length >= 4) { const l = q.slice(-4); if (dnum(l[3][0]) - dnum(l[0][0]) < 300) {
      const sm = i => l.some(p => p[i] == null) ? null : l.reduce((a, p) => a + p[i], 0);
      return { rev: sm(1), ebit: sm(2), ni: sm(3), src: "4 kvartal" }; } }
    const y = known(s.y, ds, cfg.REPORT_LAG_Y, cfg).filter(p => p[1] != null);
    if (y.length) { const p = y[y.length - 1]; return { rev: p[1], ebit: p[2], ni: p[3], src: "helår " + p[0].slice(0, 4) }; }
    return null;
  }
  function growthScore(s, ds, cfg) {
    const q = known(s.q, ds, cfg.REPORT_LAG_Q, cfg).filter(p => p[1] != null && p[1] > 0);
    let g = null, how = "";
    if (q.length >= 8) { const a = q.slice(-4).reduce((x, p) => x + p[1], 0), b = q.slice(-8, -4).reduce((x, p) => x + p[1], 0); g = a / b - 1; how = "senaste 4 kvartal mot 4 före"; }
    else if (q.length >= 5) { const l = q[q.length - 1], p = q.find(x => Math.abs(dnum(l[0]) - dnum(x[0]) - 365) < 40); if (p) { g = l[1] / p[1] - 1; how = "senaste kvartal mot samma kvartal i fjol"; } }
    if (g === null) { const y = known(s.y, ds, cfg.REPORT_LAG_Y, cfg).filter(p => p[1] != null && p[1] > 0); if (y.length >= 2) { g = y[y.length - 1][1] / y[y.length - 2][1] - 1; how = "helår mot föregående helår"; } }
    if (g === null) return { v: 3, why: "Omsättningsdata saknas (neutral 3)", miss: true };
    const v = g > 0.10 ? 5 : g > 0.05 ? 4 : g >= 0 ? 3 : g >= -0.05 ? 2 : 1;
    return { v, raw: g, why: `Omsättning ${g >= 0 ? "+" : ""}${fmt(g * 100)} % (${how})` };
  }
  function marginScore(s, ds, cfg) {
    let p = known(s.q, ds, cfg.REPORT_LAG_Q, cfg); let kind = "kvartal";
    p = p.filter(x => x[1] > 0 && x[2] != null);
    if (p.length < 4) { p = known(s.y, ds, cfg.REPORT_LAG_Y, cfg).filter(x => x[1] > 0 && x[2] != null); kind = "år"; }
    p = p.slice(-8);
    if (p.length < 3) return { v: 3, why: "För få perioder med rörelseresultat (neutral 3)", miss: true };
    const m = p.map(x => x[2] / x[1] * 100), last = m[m.length - 1];
    const spread = Math.max(...m) - Math.min(...m), fall = last - mean(m.slice(0, -1));
    let v = 3;
    if (last < 0 && fall < 0) v = 1; else if (spread < 2 && fall > -1) v = 5; else if (spread < 4 && fall > -2) v = 4; else if (fall < -3) v = 2;
    return { v, raw: last, why: `Marginal ${fmt(last)} %, spridning ${fmt(spread)} p.e., förändring ${fall >= 0 ? "+" : ""}${fmt(fall)} p.e. (${p.length} ${kind})` };
  }
  function insiderScore(s, ds, cfg, mcapSek) {
    const from = addDays(ds, -cfg.INSIDER_WINDOW_DAYS);
    const tx = (s.ins || []).filter(t => t[0] > from && t[0] <= ds && t[1] != null);
    if (!tx.length) return { v: 3, why: `Inga insideraffärer senaste ${cfg.INSIDER_WINDOW_DAYS} dagarna`, none: true };
    const net = tx.reduce((a, t) => a + t[1], 0), buys = tx.filter(t => t[2]).length;
    let v = 3;
    if (buys >= 3 && net > 0) v = 5; else if (mcapSek && net > 1e-4 * mcapSek) v = 4.5; else if (net > 0) v = 4;
    else if (mcapSek && net < -1e-3 * mcapSek) v = 1.5; else if (net < 0) v = 2.5;
    return { v, raw: net, why: `${tx.length} affärer (${buys} köp), netto ${net >= 0 ? "+" : ""}${fmt(net / 1e6, 2)} Mkr` };
  }
  function peadScore(s, k, ds, ctx, cfg) {
    const er = (s.er || []).filter(e => e <= ds); if (!er.length) return { v: 3, why: "Rapportdatum saknas (neutral 3)", miss: true };
    const e = er[er.length - 1]; const D = ctx.D;
    let t0 = -1; for (let j = Math.max(0, k - cfg.PEAD_WINDOW - 5); j <= k; j++) if (D[s.gi[j]] >= e) { t0 = j; break; }
    if (t0 < 22 || k - t0 > cfg.PEAD_WINDOW) return { v: 3, why: `Senaste rapport ${e}, utanför fönstret på ${cfg.PEAD_WINDOW} handelsdagar` };
    const t1 = Math.min(t0 + 1, k), b = t0 - 1;
    const r = s.c[t1] / s.c[b] - 1, ri = ctx.cumIdx[s.gi[t1]] / ctx.cumIdx[s.gi[b]] - 1;
    const atrv = s.atr[b]; if (!(atrv > 0)) return { v: 3, why: "ATR saknas" };
    const move = (r - ri) * s.c[b] / atrv;
    const vb = mean(s.v.slice(t0 - 21, t0).filter(x => x != null)), va = mean(s.v.slice(t0, t1 + 1).filter(x => x != null));
    const vr = vb > 0 ? va / vb : 1;
    let v = 3;
    if (move >= 2 && vr >= 1.5) v = 5; else if (move >= 1) v = 4; else if (move <= -2 && vr >= 1.5) v = 1; else if (move <= -1) v = 2;
    return { v, raw: move, why: `Rapport ${e}: ${move >= 0 ? "+" : ""}${fmt(move)} ATR mot index, volym ${fmt(vr)}× normalt` };
  }

  // ---------- teknik
  function volRatio(s, k) { // högsta volym senaste 5 dagarna mot snittet de 20 dagarna före
    if (k < 26) return 1; const a = Math.max(...s.v.slice(k - 4, k + 1).map(x => x || 0)); const b = mean(s.v.slice(k - 25, k - 5).map(x => x || 0)); return b > 0 ? a / b : 1;
  }
  function techScores(s, k, cfg) {
    const c = s.c, h = s.h, l = s.l, o = s.o, sm = s.sma, A = s.atr[k], ck = c[k], out = {};
    const n = cfg.SMA_CONFIRM_DAYS;
    let confirmed = k >= cfg.SMA_TREND + n; for (let j = k - n + 1; j <= k && confirmed; j++) if (!(c[j] < sm[j] * (1 - cfg.SMA_CONFIRM_BUFFER))) confirmed = false;
    const okSma = isFinite(sm[k]) && k >= 20 && isFinite(sm[k - 20]);
    if (!okSma) out.trend = { v: 3, why: "För kort historik för SMA (neutral 3)", miss: true };
    else { const slope = sm[k] / sm[k - 20] - 1, above = ck > sm[k];
      const v = above ? (slope > cfg.SMA_RISE ? 5 : 4) : (!confirmed ? 3 : (slope < 0 ? 1 : 2));
      out.trend = { v, why: `${above ? "Över" : "Under"} SMA${cfg.SMA_TREND} (${fmt(sm[k], 2)}), snittet ${slope >= 0 ? "+" : ""}${fmt(slope * 100)} % på 20 dagar${confirmed ? ", bekräftat brott" : ""}` }; }
    // momentum / RSI
    if (cfg.RSI_MODE === "mom12_1") out.momRaw = k >= 252 ? c[k - 21] / c[k - 252] - 1 : null;
    else { const r = s.rsi[k]; let v = 3;
      if (isFinite(r)) v = cfg.RSI_MODE === "momentum" ? (r > 70 ? 4 : r >= 55 ? 5 : r >= 45 ? 3 : r >= 30 ? 2 : 1) : (r < 30 ? 5 : r < 40 ? 4 : r <= 60 ? 3 : r <= 70 ? 2 : 1);
      out.mom = { v, why: `RSI(${cfg.RSI_LEN}) = ${fmt(r)} (läge ${cfg.RSI_MODE})` }; }
    // avstånd
    const K2 = cfg.DIST_K; const dist = okSma && A > 0 ? (ck - sm[k]) / A : null;
    if (dist == null) out.dist = { v: 3, why: "Saknas (neutral 3)", miss: true };
    else { const v = dist >= 0 ? (dist <= 2 * K2 ? 5 : dist <= 4 * K2 ? 4 : 2) : (dist >= -K2 ? 3 : dist >= -3 * K2 ? 2 : 1);
      out.dist = { v, why: `${dist >= 0 ? "+" : ""}${fmt(dist)} ATR från SMA (gränser ±${fmt(2 * K2)} / ${fmt(4 * K2)})${v === 2 && dist > 0 ? ", överextenderad" : ""}` }; }
    // pivåer
    const K = cfg.PIVOT_K, from = k - cfg.SR_LOOKBACK;
    const H = s.piv.hi.filter(p => p[0] + K <= k && p[0] >= from), L = s.piv.lo.filter(p => p[0] + K <= k && p[0] >= from);
    const recent = c.slice(Math.max(0, k - 5), k);
    const resAbove = H.filter(p => p[1] > ck).map(p => p[1]), supBelow = L.filter(p => p[1] < ck).map(p => p[1]);
    const res = resAbove.length ? Math.min(...resAbove) : null, sup = supBelow.length ? Math.max(...supBelow) : null;
    out.levels = { res, sup };
    if (!(A > 0) || k < 30) out.sr = { v: 3, why: "För kort historik (neutral 3)", miss: true };
    else {
      const brk = H.find(p => ck > p[1] && recent.some(x => x <= p[1])), brd = L.find(p => ck < p[1] && recent.some(x => x >= p[1]));
      let v = 3, why = "Varken nära stöd eller motstånd";
      if (brk) { const vr = volRatio(s, k); if (vr >= cfg.BREAKOUT_VOL) { v = 5; why = `Utbrott över motstånd ${fmt(brk[1], 2)} senaste 5 dagarna, volym ${fmt(vr)}× normalt`; } else { v = 4; why = `Utbrott över motstånd ${fmt(brk[1], 2)} men utan volymbekräftelse (${fmt(vr)}× normalt)`; } }
      else if (brd) { v = 1; why = `Brott under stöd ${fmt(brd[1], 2)}`; }
      else if (!resAbove.length) { v = 4.5; why = "Inget motstånd ovanför – fritt fält"; }
      else if (sup != null && ck - sup <= 1.5 * A) { v = 4; why = `${fmt((ck - sup) / A)} ATR över stöd ${fmt(sup, 2)}`; }
      else if (res != null && res - ck <= A) { v = 2.5; why = `${fmt((res - ck) / A)} ATR under motstånd ${fmt(res, 2)}`; }
      out.sr = { v, why };
    }
    // formationer
    { let v = 3; const why = [];
      if (H.length >= 2 && L.length >= 2) { const [h1, h2] = H.slice(-2), [l1, l2] = L.slice(-2);
        if (h2[1] > h1[1] && l2[1] > l1[1]) { v++; why.push("högre toppar och bottnar"); }
        else if (h2[1] < h1[1] && l2[1] < l1[1]) { v--; why.push("lägre toppar och bottnar"); }
        if (A > 0 && Math.abs(l2[1] - l1[1]) <= A) { const mid = H.filter(p => p[0] > l1[0] && p[0] < l2[0]); if (mid.length) { const neck = Math.max(...mid.map(p => p[1]));
          if (ck > neck && c.slice(Math.max(0, k - 10), k).some(x => x <= neck)) { v++; why.push("dubbelbotten med utbrott"); } } }
        if (A > 0 && Math.abs(h2[1] - h1[1]) <= A) { const mid = L.filter(p => p[0] > h1[0] && p[0] < h2[0]); if (mid.length) { const neck = Math.min(...mid.map(p => p[1]));
          if (ck < neck && c.slice(Math.max(0, k - 10), k).some(x => x >= neck)) { v--; why.push("dubbeltopp med brott"); } } } }
      if (k > 41 && A > 0) { const bh = Math.max(...h.slice(k - 40, k)), bl = Math.min(...l.slice(k - 40, k));
        if (bh - bl < 8 * A) { if (ck > bh) { if (volRatio(s, k) >= cfg.BREAKOUT_VOL) { v++; why.push("utbrott ur smal bas med volym"); } else why.push("utbrott ur smal bas utan volym (räknas inte)"); } else if (ck < bl) { v--; why.push("brott nedåt ur smal bas"); } } }
      out.form = { v: clamp(v, 1, 5), why: why.length ? why.join(", ") : "Ingen formation (start 3)" }; }
    // candlesticks
    { let res2 = { v: 3, why: "Ingen vändningscandle senaste 3 dagarna" };
      for (let i = k; i >= Math.max(3, k - 2); i--) {
        const body = x => Math.abs(c[x] - o[x]), rng = x => h[x] - l[x] || 1e-9, lowS = x => Math.min(o[x], c[x]) - l[x], upS = x => h[x] - Math.max(o[x], c[x]);
        const downBefore = c[i - 1] < s.sma10[i - 1] && s.rsi[i - 1] < 45, upBefore = c[i - 1] > s.sma10[i - 1] && s.rsi[i - 1] > 55;
        let buy = null, sell = null;
        if (downBefore) {
          if (c[i - 1] < o[i - 1] && c[i] > o[i] && o[i] <= c[i - 1] && c[i] >= o[i - 1]) buy = "bullish engulfing";
          else if (lowS(i) >= 2 * Math.max(body(i), 1e-9) && upS(i) <= Math.max(body(i), 0.1 * rng(i))) buy = "hammare";
          else if (body(i - 1) <= 0.1 * rng(i - 1) && c[i] > h[i - 1]) buy = "bekräftad doji";
          else if (c[i - 2] < o[i - 2] && body(i - 2) > 0.5 * rng(i - 2) && body(i - 1) < 0.3 * body(i - 2) && c[i] > o[i] && c[i] > (o[i - 2] + c[i - 2]) / 2) buy = "morgonstjärna";
        }
        if (upBefore) {
          if (c[i - 1] > o[i - 1] && c[i] < o[i] && o[i] >= c[i - 1] && c[i] <= o[i - 1]) sell = "bearish engulfing";
          else if (upS(i) >= 2 * Math.max(body(i), 1e-9) && lowS(i) <= Math.max(body(i), 0.1 * rng(i))) sell = "stjärnfall";
          else if (body(i - 1) <= 0.1 * rng(i - 1) && c[i] < l[i - 1]) sell = "doji följd av stängning under botten";
          else if (c[i - 2] > o[i - 2] && body(i - 2) > 0.5 * rng(i - 2) && body(i - 1) < 0.3 * body(i - 2) && c[i] < o[i] && c[i] < (o[i - 2] + c[i - 2]) / 2) sell = "aftonstjärna";
        }
        const when = i === k ? "i dag" : `för ${k - i} dag${k - i > 1 ? "ar" : ""} sedan`;
        if (buy) { const atSup = L.some(p => p[1] <= l[i] + 0.5 * A && p[1] >= l[i] - 1.5 * A); res2 = { v: atSup ? 5 : 4.5, why: `Köpcandle: ${buy} ${when}${atSup ? " vid stöd" : ""}` }; break; }
        if (sell) { res2 = { v: 1.5, why: `Säljcandle: ${sell} ${when}` }; break; }
      }
      out.candle = res2; }
    out.confirmed = confirmed; out.distAtr = dist;
    return out;
  }

  function lowbetaRaw(s, k, ctx) {
    const e = k - 1; if (e < 253) return null; const xs = [], ys = [];
    for (let j = e - 251; j <= e; j++) { const r = s.c[j] / s.c[j - 1] - 1; if (!isFinite(r)) continue; ys.push(r); xs.push(ctx.idxRet[s.gi[j]]); }
    const mx = mean(xs), my = mean(ys); let cov = 0, vx = 0; for (let i = 0; i < xs.length; i++) { cov += (xs[i] - mx) * (ys[i] - my); vx += (xs[i] - mx) ** 2; }
    return vx > 0 ? cov / vx : null;
  }

  // ---------- en screening per datum
  function evaluate(ctx, T, cfg) {
    indicators(ctx, cfg);
    const ds = ctx.D[T], macro = macroAt(ctx, ds, cfg), rows = [];
    for (const s of ctx.stocks) {
      const k = lastLE(s.gi, T); if (k < 59 || T - s.gi[k] > 10) continue;
      const last = s.c[s.c.length - 1];
      const mcapT = s.sh ? s.sh * s.c[k] : (s.mcap ? s.mcap * s.c[k] / last : null);
      const toSek = s.mcap_sek && s.mcap ? s.mcap_sek / s.mcap : 1;
      const mcapSek = mcapT != null ? mcapT * toSek : null;
      if (cfg.MIN_MCAP_SEK > 0 && (mcapSek == null || mcapSek < cfg.MIN_MCAP_SEK)) continue;
      if (cfg.MAX_MCAP_SEK > 0 && (mcapSek == null || mcapSek >= cfg.MAX_MCAP_SEK)) continue;
      const fxs = s.mcap_sek && s.mcap ? s.mcap_sek / s.mcap : ((ctx.data.fx || {})[s.cur] || 1);
      let to = 0, tn = 0; for (let j = Math.max(0, k - 19); j <= k; j++) { to += (s.c[j] || 0) * (s.v[j] || 0); tn++; }
      const turnover = tn ? to / tn * fxs : 0;
      const r = { s, k, ds, price: s.c[k], mcapSek, hist: k + 1, fxs, turnover, liquid: !(cfg.MIN_TURNOVER_SEK > 0) || turnover >= cfg.MIN_TURNOVER_SEK };
      r.tech = techScores(s, k, cfg);
      r.beta = lowbetaRaw(s, k, ctx);
      r.fund = { growth: growthScore(s, ds, cfg), margin: marginScore(s, ds, cfg), insider: insiderScore(s, ds, cfg, mcapSek), pead: peadScore(s, k, ds, ctx, cfg) };
      // värderingsnyckeltal
      const t = ttm(s, ds, cfg), fx = s.fx || 1; r.ttm = t; r.vals = {};
      if (t && mcapT) {
        if (t.ebit > 0) r.vals.evebit = (mcapT + (s.nd || 0) * fx) / (t.ebit * fx);
        if (t.ni > 0) r.vals.pe = mcapT / (t.ni * fx);
        if (t.rev > 0) r.vals.ps = mcapT / (t.rev * fx);
        for (const key in r.vals) if (!(r.vals[key] > 0)) delete r.vals[key];
      }
      r.macroV = r.s.sector && macro.phase != null ? (cfg.SECTOR_TABLE || SECTOR_TABLE)[r.s.sector][macro.phase] : 3;
      rows.push(r);
    }
    // tvärsnitt: momentum, låg beta, värdering
    if (cfg.RSI_MODE === "mom12_1") {
      const have = rows.filter(r => r.tech.momRaw != null), p = pctRank(have.map(r => r.tech.momRaw));
      have.forEach((r, i) => r.tech.mom = { v: 1 + 4 * p[i], why: `Kurs 1 mån sedan / 12 mån sedan: ${r.tech.momRaw >= 0 ? "+" : ""}${fmt(r.tech.momRaw * 100)} % (bättre än ${fmt(p[i] * 100, 0)} % av bolagen)` });
      rows.filter(r => r.tech.momRaw == null).forEach(r => r.tech.mom = { v: 3, why: "Under 12 månaders historik (neutral 3)", miss: true });
    }
    { const have = rows.filter(r => r.beta != null), p = pctRank(have.map(r => r.beta));
      have.forEach((r, i) => r.lowbeta = { v: 1 + 4 * (1 - p[i]), why: `Beta ${fmt(r.beta, 2)} mot likaviktat nordiskt index` });
      rows.filter(r => r.beta == null).forEach(r => r.lowbeta = { v: 3, why: "Under ett års historik (neutral 3)", miss: true }); }
    { const bySec = {}; rows.forEach(r => (bySec[r.s.sector || "?"] ||= []).push(r));
      for (const key of ["evebit", "pe", "ps"]) {
        for (const sec in bySec) {
          let grp = bySec[sec].filter(r => r.vals[key] != null), peer = "sektorn";
          if (grp.length < 5 || sec === "?") { grp = rows.filter(r => (r.s.sector || "?") === sec && r.vals[key] != null); const all = rows.filter(r => r.vals[key] != null); const p = pctRank(all.map(r => r.vals[key])); const m = new Map(all.map((r, i) => [r, p[i]])); grp.forEach(r => { (r.vpct ||= {})[key] = 1 - m.get(r); r.vpeer = "hela marknaden"; }); continue; }
          const p = pctRank(grp.map(r => r.vals[key])); grp.forEach((r, i) => { (r.vpct ||= {})[key] = 1 - p[i]; r.vpeer = peer; });
        }
      }
      for (const r of rows) { const p = r.vpct || {}; let sw = 0, sv = 0; for (const key in p) { sw += cfg.VAL_W[key]; sv += cfg.VAL_W[key] * p[key]; }
        const names = { evebit: "EV/EBIT", pe: "P/E", ps: "P/S" };
        r.val = sw > 0 ? { v: 1 + 4 * sv / sw, why: Object.keys(r.vals).map(k2 => `${names[k2]} ${fmt(r.vals[k2])}`).join(", ") + ` – billigare än ${fmt(sv / sw * 100, 0)} % av ${r.vpeer}` }
                       : { v: 3, why: "Inga värderingsnyckeltal (neutral 3)", miss: true }; } }
    // pelare och betyg
    const wavg = (obj, W) => { let a = 0, b = 0; for (const key in W) if (obj[key]) { a += W[key] * obj[key].v; b += W[key]; } return b ? a / b : 3; };
    const mw = cfg.METHODS[cfg.METHOD] || cfg.METHODS.M3;
    for (const r of rows) {
      r.pillars = { tech: wavg(r.tech, cfg.TECH_W), macro: r.macroV, fund: wavg(r.fund, cfg.FUND_W), val: r.val.v };
      const P = r.pillars, avg = (mw[0] * P.tech + mw[1] * P.macro + mw[2] * P.fund + mw[3] * P.val) / (mw[0] + mw[1] + mw[2] + mw[3]);
      r.comp = cfg.METHOD === "M3" ? (1 - cfg.LOWBETA_W) * avg + cfg.LOWBETA_W * r.lowbeta.v : avg;
    }
    if (cfg.METHOD === "M3") { const p = pctRank(rows.map(r => r.comp)); rows.forEach((r, i) => { r.pct = p[i]; r.score = 1 + 9 * p[i]; r.grade = p[i] > 0.8 ? 5 : p[i] > 0.6 ? 4 : p[i] > 0.4 ? 3 : p[i] > 0.2 ? 2 : 1; }); }
    else { const G = cfg.GRADE_CUTS; rows.forEach(r => { r.grade = r.comp < G[0] ? 1 : r.comp < G[1] ? 2 : r.comp < G[2] ? 3 : r.comp < G[3] ? 4 : 5;
      if (cfg.METHOD === "M2" && r.tech.confirmed) r.grade = Math.min(r.grade, 2); r.score = clamp(1 + (r.comp - 1) * 9 / 4, 1, 10); }); }
    // marknadsklimat: likaviktat index mot sitt snitt + andel bolag över SMA
    const market = (() => { const n = cfg.MKT_SMA, ci = ctx.cumIdx; let idxAbove = null, smaI = null;
      if (T >= n) { let sm = 0; for (let j = T - n + 1; j <= T; j++) sm += ci[j]; smaI = sm / n; idxAbove = ci[T] > smaI; }
      const valid = rows.filter(r => isFinite(r.s.sma[r.k])), breadth = valid.length ? valid.filter(r => r.price > r.s.sma[r.k]).length / valid.length : null;
      const bad = (idxAbove === false ? 1 : 0) + (breadth != null && breadth < cfg.MKT_BREADTH_MIN ? 1 : 0);
      return { idxAbove, idxDist: smaI ? ci[T] / smaI - 1 : null, breadth, regime: bad === 2 ? "risk-off" : bad === 1 ? "försiktig" : "risk-on" }; })();
    for (const r of rows) {
      const above = isFinite(r.s.sma[r.k]) && r.price > r.s.sma[r.k], good = r.grade >= cfg.BUY_GRADE;
      r.signal = r.tech.confirmed ? "SÄLJ/UNDVIK" : good && above && r.tech.distAtr > 4 * cfg.DIST_K ? "KÖP VID REKYL" : good && above ? "KÖP" : good ? "BEVAKA" : r.grade <= cfg.SELL_GRADE ? "SÄLJ" : "BEHÅLL/NEUTRAL";
      if (BUYISH.has(r.signal) && !r.liquid) { r.signal = "BEVAKA"; r.blocked = "likviditet"; }
      else if (BUYISH.has(r.signal) && market.regime === "risk-off" && cfg.MARKET_FILTER === "stopp") { r.signal = "BEVAKA"; r.blocked = "marknad"; }
      r.stopSma = r.s.sma[r.k] * (1 - cfg.SMA_CONFIRM_BUFFER); r.stopTrail = r.price - cfg.TRAIL_ATR * r.s.atr[r.k];
      const res = r.tech.levels.res, risk = r.price - r.stopTrail;
      r.rr = res != null && risk > 0 ? (res - r.price) / risk : null; r.free = res == null;
      if (risk > 0) { const byRisk = Math.floor(cfg.CAPITAL_SEK * cfg.RISK_PER_TRADE / (risk * r.fxs)), byCap = Math.floor(cfg.CAPITAL_SEK / cfg.MAX_POSITIONS / (r.price * r.fxs)), sh = Math.max(0, Math.min(byRisk, byCap));
        r.size = { shares: sh, sek: sh * r.price * r.fxs, riskSek: sh * risk * r.fxs, capped: byCap < byRisk }; }
    }
    return { ds, T, macro, market, rows };
  }

  // ---------- full körning: idag + 26 veckor bakåt för signalens ålder
  function weekEnds(D, n) { const out = []; let lastKey = null;
    for (let i = D.length - 1; i >= 0 && out.length < n; i--) { const d = dnum(D[i]), key = Math.floor((d + 3) / 7); if (key !== lastKey) { out.push(i); lastKey = key; } }
    return out; }
  function run(ctx, cfg, weeks = 27) {
    const ends = weekEnds(ctx.D, weeks); const cur = evaluate(ctx, ends[0], cfg);
    const hist = new Map(cur.rows.map(r => [r.s.t, []]));
    for (let w = 0; w < ends.length; w++) {
      const ev = w === 0 ? cur : evaluate(ctx, ends[w], cfg); const m = new Map(ev.rows.map(r => [r.s.t, r]));
      for (const [t, arr] of hist) { const r = m.get(t); arr.push(r ? { ds: ev.ds, signal: r.signal, score: r.score, grade: r.grade } : { ds: ev.ds, signal: null }); }
    }
    for (const r of cur.rows) { const h = hist.get(r.s.t); r.history = h.slice().reverse(); let age = 0; for (const x of h) { if (x.signal && BUYISH.has(x.signal)) age++; else break; } r.age = age; }
    return cur;
  }

  function warnings(r, cfg) {
    const w = [];
    if (r.s.c !== "SE") w.push("Ej svenskt bolag: insiderdata från Yahoo är gles, insiderbetyget blir oftast neutralt 3.");
    if (r.hist < cfg.MIN_HISTORY) w.push(`Bara ${r.hist} dagars kurshistorik: momentum, beta och stöd/motstånd kan bli neutrala.`);
    if (!r.s.sector) w.push("Okänd sektor: makrobetyget blir 3 och värderingen jämförs mot hela marknaden.");
    if (r.fund.growth.miss && r.fund.margin.miss) w.push("Rapportdata saknas: fundamentapelaren är i stort sett neutral.");
    if (r.val.miss) w.push("Värderingsnyckeltal saknas: värderingspelaren är neutral 3.");
    if (!(r.s.er || []).length) w.push(`Rapportdatum saknas: schablonen ${cfg.REPORT_LAG_Q}/${cfg.REPORT_LAG_Y} dagar används och rapportreaktionen blir 3.`);
    if (r.signal === "KÖP VID REKYL") w.push("Överextenderad: vänta på en rekyl mot SMA innan köp.");
    if (r.blocked === "likviditet") w.push(`Låg likviditet: omsättning ca ${fmt(r.turnover / 1e6, 2)} Mkr/dag (gräns ${fmt(cfg.MIN_TURNOVER_SEK / 1e6, 1)} Mkr). Köpsignalen är spärrad.`);
    else if (!r.liquid) w.push(`Låg likviditet: omsättning ca ${fmt(r.turnover / 1e6, 2)} Mkr/dag. Räkna med stor spread.`);
    if (r.blocked === "marknad") w.push("Marknaden är i risk-off: köpsignalen är spärrad av marknadsfiltret.");
    const days = d => d ? dnum(d) - dnum(r.ds) : null;
    if (r.s.nx && days(r.s.nx) >= 0 && days(r.s.nx) <= cfg.REPORT_WARN_DAYS) w.push(`Rapport ${r.s.nx} (om ${days(r.s.nx)} dagar): kursen kan röra sig kraftigt. Överväg att vänta med köp.`);
    if (r.s.exd && days(r.s.exd) >= 0 && days(r.s.exd) <= cfg.REPORT_WARN_DAYS) w.push(`Utdelning: x-dag ${r.s.exd} (om ${days(r.s.exd)} dagar). Kursen sjunker med utdelningen den dagen.`);
    return w;
  }

  // ---------- exempeldata (påhittade bolag)
  function demo(seed = 7) {
    let S = seed; const rnd = () => (S = S * 16807 % 2147483647) / 2147483647, nrm = () => { let u = 0, v = 0; while (!u) u = rnd(); while (!v) v = rnd(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
    const dates = [], endD = (() => { const t = new Date(); return Date.UTC(t.getFullYear(), t.getMonth(), t.getDate()) / 864e5; })(); for (let d = endD - 790; d <= endD; d++) { const wd = new Date(d * 864e5).getUTCDay(); if (wd && wd < 6) dates.push(new Date(d * 864e5).toISOString().slice(0, 10)); }
    const nD = dates.length, mkt = [0]; for (let i = 1; i < nD; i++) mkt.push(0.0006 + 0.008 * nrm());
    const secs = Object.keys(YAHOO_SECTOR), pre = ["Norrsken", "Fjällvik", "Havbris", "Granlund", "Ljusberg", "Solvind", "Kustlinje", "Älvdal", "Björkö", "Isfjord", "Stenhamn", "Vinterö", "Tallmo", "Sjöberga", "Myrhult", "Gråsten", "Lövnäs", "Rimfrost", "Klippan", "Dimvik", "Ekholm", "Hagby", "Ravnsborg", "Lahti Nord", "Vesterhav", "Saltfjell", "Ostra Kaj", "Ängsö", "Torvik", "Kvarnby"];
    const suf = { "Technology": "Systems", "Consumer Cyclical": "Retail", "Communication Services": "Media", "Industrials": "Industri", "Financial Services": "Finans", "Real Estate": "Fastigheter", "Basic Materials": "Metall", "Energy": "Energi", "Healthcare": "Medical", "Consumer Defensive": "Livs", "Utilities": "Kraft" };
    const ctry = [["SE", "Stockholm", ".ST", "SEK", 1], ["SE", "Stockholm", ".ST", "SEK", 1], ["NO", "Oslo", ".OL", "NOK", 0.95], ["DK", "Köpenhamn", ".CO", "DKK", 1.6], ["FI", "Helsingfors", ".HE", "EUR", 11.4]];
    const stocks = [];
    for (let n = 0; n < 150; n++) {
      const sec = secs[n % secs.length], cc = ctry[Math.floor(rnd() * ctry.length)], name = `${pre[n % pre.length]} ${suf[sec]}${n >= pre.length ? " " + "BCDEFG"[Math.floor(n / pre.length) - 1] : ""}`;
      const beta = 0.4 + rnd() * 1.2, vol = 0.010 + rnd() * 0.018, mu1 = (nrm() * 0.25 + 0.06) / 252, mu2 = (nrm() * 0.30 + 0.12) / 252, sw = 200 + Math.floor(rnd() * 300);
      const start = n % 13 === 0 ? 200 + Math.floor(rnd() * 150) : 0;
      const pubs = []; for (let y = 2024; y <= 2026; y++) for (const qm of [3, 6, 9, 12]) { const end = `${y}-${String(qm).padStart(2, "0")}-${qm === 6 || qm === 9 ? 30 : 31}`; const pub = addDays(end, 18 + Math.floor(rnd() * 30)); if (pub <= dates[nD - 1]) pubs.push([end, pub]); }
      const surpr = pubs.map(() => nrm());
      const o = [], h = [], l = [], c = [], v = []; let p = 20 + rnd() * 300;
      for (let i = start; i < nD; i++) {
        const pi = pubs.findIndex(x => x[1] === dates[i]); let jump = 0, vm = 1;
        if (pi >= 0) { jump = surpr[pi] * vol * 3; vm = 2 + Math.abs(surpr[pi]) * 1.5; }
        const r = (i < sw ? mu1 : mu2) + beta * mkt[i] + vol * nrm() + jump, op = p * (1 + vol * 0.3 * nrm()); p = Math.max(1, p * (1 + r));
        const hi = Math.max(op, p) * (1 + Math.abs(nrm()) * vol * 0.5), lo = Math.min(op, p) * (1 - Math.abs(nrm()) * vol * 0.5);
        o.push(+op.toFixed(3)); h.push(+hi.toFixed(3)); l.push(+lo.toFixed(3)); c.push(+p.toFixed(3)); v.push(Math.round((n % 7 === 6 ? 300 : 5e4) * Math.exp(nrm() * 0.4) * vm));
      }
      const sh = Math.round((Math.exp(18 + rnd() * 7)) / (p * cc[4]));
      let rev = 200e6 + rnd() * 5e9; const g = nrm() * 0.04 + 0.015, mg = sec === "Real Estate" ? 0.45 : 0.04 + rnd() * 0.2, mgTr = nrm() * 0.004, mgNoise = rnd() * 0.03;
      const q = pubs.map((x, i) => { rev *= 1 + g + nrm() * 0.03; const m = mg + mgTr * i + nrm() * mgNoise; return [x[0], Math.round(rev / 4), Math.round(rev / 4 * m), Math.round(rev / 4 * m * 0.75), x[1]]; });
      const ins = []; if (cc[0] === "SE") { const k = Math.floor(rnd() * 6); for (let j = 0; j < k; j++) { const d = dates[Math.floor(nD - 1 - rnd() * 250)]; const buy = rnd() < 0.55; ins.push([d, (buy ? 1 : -1) * Math.round(2e5 + rnd() * 4e6), buy]); } }
      stocks.push({ t: (name.replace(/[^A-Za-zÅÄÖåäö]/g, "").slice(0, 5).toUpperCase()) + n + cc[2], n: name, c: cc[0], x: cc[1], sec: n % 29 === 5 ? "" : sec, cur: cc[3], fcur: cc[3], fx: 1,
        mcap: sh * p, mcap_sek: sh * p * cc[4], sh, nd: Math.round((nrm() * 0.5 + 0.3) * rev * (sec === "Real Estate" ? 6 : 1)), q, y: [], er: n % 17 === 3 ? [] : pubs.map(x => x[1]), ins, nx: n % 9 === 2 ? addDays(dates[nD - 1], 2 + n % 5) : null, exd: n % 23 === 4 ? addDays(dates[nD - 1], 3) : null,
        s0: start, di: c.map((_, i) => i), o, h, l, cl: c, v });
    }
    const mk = (id, base, f) => { const obs = []; let x = base; for (let m = 0; m < 143; m++) { x *= 1 + f(m); obs.push([`${2015 + Math.floor(m / 12)}-${String(m % 12 + 1).padStart(2, "0")}`, +x.toFixed(3)]); } return { id, obs }; };
    const macro = { g_us: mk("INDPRO", 100, m => 0.0015 + (m > 130 ? 0.004 : 0) + 0.002 * Math.sin(m / 9)), g_se: mk("SWEPROINDMISMEI", 100, m => 0.001 + (m > 129 ? 0.005 : 0) + 0.003 * Math.sin(m / 8)),
      i_us: mk("CPIAUCSL", 240, m => 0.002 + (m > 128 ? 0.003 : 0) + 0.001 * Math.sin(m / 11)), i_se: mk("CP0000SEM086NEST", 100, m => 0.0018 + (m > 130 ? 0.0035 : 0) + 0.001 * Math.sin(m / 10)) };
    return { version: 1, generated: dates[nD - 1] + " 18:08", source: "exempel", dates, macro, stocks };
  }

  return { dnum, lastLE, DEFAULTS, PHASES, SECTOR_TABLE, YAHOO_SECTOR, BUYISH, prepare, run, evaluate, warnings, demo, macroAt, fmt };
})();
if (typeof module !== "undefined") module.exports = Engine;
