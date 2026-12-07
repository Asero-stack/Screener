// backtest.js - spelar upp screenerns regler vecka för vecka med samma poängmotor som sidan.
// Kör: node --max-old-space-size=6144 backtest.js [backtest_data.json] [backtest_results.json]
const fs = require("fs");
const E = require("./engine.js");

const IN = process.argv[2] || "backtest_data.json", OUT = process.argv[3] || "backtest_results.json";
const START = process.env.BT_START || "2010-01-01", OOS = process.env.BT_OOS || "2019-01-01", CAPITAL = 500000, MAXPOS = 20;
// Avanzas courtageklasser: billigaste klassen per affär
const CLASSES = [[0.0025, 1], [0.0015, 39], [0.00069, 69]], FAST = 99;
const courtage = a => Math.min(FAST, ...CLASSES.map(([p, m]) => Math.max(p * a, m)));
// Spread per affär efter börsvärde (uppskattning, ärligare än en fast 0,10 %)
const spread = m => m == null ? 0.01 : m >= 10e9 ? 0.001 : m >= 1e9 ? 0.003 : 0.01;
const cost = (a, s, m) => courtage(a) + a * spread(m) + (s.cur !== "SEK" ? a * 0.0025 : 0);

const t0 = Date.now();
const data = JSON.parse(fs.readFileSync(IN, "utf8"));
const ctx = E.prepare(data), D = ctx.D, nD = D.length;
console.log(`Data: ${ctx.stocks.length} bolag, ${nD} dagar (${D[0]}–${D[nD - 1]}), inläst på ${((Date.now() - t0) / 1000).toFixed(0)} s`);

// senaste stapel <= g per bolag, för snabb uppslagning
for (const s of ctx.stocks) { const a = new Int32Array(nD).fill(-1); let k = -1; for (let g = 0; g < nD; g++) { while (k + 1 < s.gi.length && s.gi[k + 1] <= g) k++; a[g] = k; } s.kAt = a; }
const weekEnd = new Set(); { let last = null; for (let i = nD - 1; i >= 0; i--) { const key = Math.floor((E.dnum(D[i]) + 3) / 7); if (key !== last) { weekEnd.add(i); last = key; } } }
const mcapAt = (s, k) => { const last = s.c[s.c.length - 1]; const toSek = s.mcap_sek && s.mcap ? s.mcap_sek / s.mcap : 1; const m = s.sh ? s.sh * s.c[k] : s.mcap ? s.mcap * s.c[k] / last : null; return m == null ? null : m * toSek; };
const inUni = (m, u) => (!u.min || (m != null && m >= u.min)) && (!u.max || (m != null && m < u.max));

function stats(eq, dates, from, to) {
  const idx = dates.map((d, i) => [d, i]).filter(([d]) => d >= from && d < to).map(x => x[1]);
  if (idx.length < 60) return null;
  const v = idx.map(i => eq[i]), r = []; for (let i = 1; i < v.length; i++) r.push(v[i] / v[i - 1] - 1);
  const yrs = (E.dnum(dates[idx[idx.length - 1]]) - E.dnum(dates[idx[0]])) / 365.25;
  const m = r.reduce((a, x) => a + x, 0) / r.length, sd = Math.sqrt(r.reduce((a, x) => a + (x - m) ** 2, 0) / r.length);
  let peak = v[0], dd = 0; for (const x of v) { peak = Math.max(peak, x); dd = Math.min(dd, x / peak - 1); }
  return { from: dates[idx[0]], to: dates[idx[idx.length - 1]], cagr: (v[v.length - 1] / v[0]) ** (1 / yrs) - 1, vol: sd * Math.sqrt(252), sharpe: sd > 0 ? m / sd * Math.sqrt(252) : 0, maxdd: dd };
}

function simulate(cfg, uni) {
  cfg = { ...cfg, MIN_MCAP_SEK: uni.min || 0, MAX_MCAP_SEK: uni.max || 0 };
  let cash = CAPITAL, costSum = 0; const pos = new Map(), pendSell = new Set(); let pendBuy = [];
  const eq = [], bench = [], dates = [], weekly = [], trades = []; let bEq = CAPITAL, riskOffWeeks = 0, totalWeeks = 0;
  const g0 = D.findIndex(d => d >= START);
  for (let g = g0; g < nD; g++) {
    // 1. sälj på öppningen
    for (const t of [...pendSell]) { const p = pos.get(t); if (!p) { pendSell.delete(t); continue; } const s = p.s, k = s.kAt[g]; if (k < 0 || s.gi[k] !== g) continue;
      const px = s.o[k] || s.c[k], amt = p.sh * px, c = cost(amt, s, mcapAt(s, k)); cash += amt - c; costSum += c;
      trades.push({ ret: (amt - c) / p.basis - 1, days: g - p.inG, oos: D[p.inG] >= OOS }); pos.delete(t); pendSell.delete(t); }
    // 2. köp på öppningen
    const keep = [];
    for (const b of pendBuy) { const s = b.s, k = s.kAt[g]; if (k < 0 || s.gi[k] !== g) { if (++b.tries < 3) keep.push(b); continue; }
      const px = s.o[k] || s.c[k]; if (!(px > 0)) continue; const m = mcapAt(s, k);
      let amt = Math.min(b.alloc, cash - 200); if (amt < 2000) continue; const c = cost(amt, s, m);
      cash -= amt + c; costSum += c; pos.set(s.t, { s, sh: amt / px, basis: amt + c, inG: g, stop: null }); }
    pendBuy = keep;
    // 3. dagens stängning: värdering och trailing stop
    let val = 0;
    for (const [t, p] of pos) { const s = p.s, k = s.kAt[g]; const c = s.c[k]; val += p.sh * c;
      if (s.gi[k] === g) { if (p.stop != null && c < p.stop) pendSell.add(t); const a = s.atr[k]; if (a > 0) p.stop = Math.max(p.stop ?? -Infinity, c - cfg.TRAIL_ATR * a); } }
    // jämförelseindex: likaviktat, samma universum
    { let sr = 0, n = 0; for (const s of ctx.stocks) { const k = s.kAt[g]; if (k < 1 || s.gi[k] !== g) continue; if (!inUni(mcapAt(s, k - 1), uni)) continue; const r = s.c[k] / s.c[k - 1] - 1; if (isFinite(r) && Math.abs(r) < 0.5) { sr += r; n++; } } if (n) bEq *= 1 + sr / n; }
    const equity = cash + val; eq.push(equity); bench.push(bEq); dates.push(D[g]);
    // 4. fredag: nya betyg och order till nästa öppning
    if (weekEnd.has(g)) {
      weekly.push([D[g], Math.round(equity), Math.round(bEq)]);
      const ev = E.evaluate(ctx, g, cfg), m = new Map(ev.rows.map(r => [r.s.t, r]));
      for (const t of pos.keys()) { const r = m.get(t); if (r && (r.signal === "SÄLJ/UNDVIK" || r.grade <= cfg.SELL_GRADE)) pendSell.add(t); }
      const held = pos.size - [...pendSell].filter(t => pos.has(t)).length;
      let slots = MAXPOS - held; if (ev.market.regime === "risk-off" && cfg.MARKET_FILTER === "halvera") slots = Math.floor(slots / 2);
      if (ev.market.regime === "risk-off") riskOffWeeks++; totalWeeks++;
      pendBuy = [];
      if (slots > 0) pendBuy = ev.rows.filter(r => E.BUYISH.has(r.signal) && !pos.has(r.s.t))
        .sort((a, b) => b.score - a.score).slice(0, slots).map(r => ({ s: r.s, alloc: equity / MAXPOS, tries: 0 }));
    }
  }
  const yrs = (E.dnum(dates[dates.length - 1]) - E.dnum(dates[0])) / 365.25, avgEq = eq.reduce((a, x) => a + x, 0) / eq.length;
  const tr = sel => { const x = trades.filter(sel); return x.length ? { n: x.length, win: x.filter(t => t.ret > 0).length / x.length, avg: x.reduce((a, t) => a + t.ret, 0) / x.length, days: x.reduce((a, t) => a + t.days, 0) / x.length } : null; };
  const per = (a) => ({ full: stats(a, dates, START, "9999"), is: stats(a, dates, START, OOS), oos: stats(a, dates, OOS, "9999") });
  return { strat: per(eq), bench: per(bench), trades: { all: tr(() => true), oos: tr(t => t.oos) }, costPerYear: costSum / yrs / avgEq, riskOff: totalWeeks ? riskOffWeeks / totalWeeks : 0, weekly };
}

const PRICE_ONLY = { ...E.DEFAULTS, METHODS: { ...E.DEFAULTS.METHODS, M3: [0.5, 0.5, 0, 0] } };
const NO_FILTER = { ...E.DEFAULTS, MARKET_FILTER: "av" }, STOP_FILTER = { ...E.DEFAULTS, MARKET_FILTER: "stopp" };
const ORIG = { ...E.DEFAULTS, MARKET_FILTER: "av", MIN_TURNOVER_SEK: 0, BREAKOUT_VOL: 0, USE_REPORT_DATES: false, FUND_W: { growth: 0.45, margin: 0.35, insider: 0.20, pead: 0 } };
const UNIS = [["alla", "Alla bolag", {}], ["stora", "Börsvärde över 1 mdr kr", { min: 1e9 }], ["sma", "Börsvärde under 1 mdr kr", { max: 1e9 }]];
const PLAN = [
  ["standard", "Standard (som sidan)", E.DEFAULTS, ["alla", "stora", "sma"]],
  ["pris", "Bara teknik, makro och låg beta", PRICE_ONLY, ["alla", "stora", "sma"]],
  ["utanfilter", "Utan marknadsfilter", NO_FILTER, ["alla", "stora"]],
  ["stoppfilter", "Marknadsfilter: stoppa köp vid risk-off", STOP_FILTER, ["alla", "stora"]],
  ["orig", "Ursprungligt system (före tilläggen)", ORIG, ["alla", "stora"]],
];
const runs = [];
for (const [cid, cname, cfg, us] of PLAN) for (const [uid, uname, uni] of UNIS.filter(u => us.includes(u[0]))) {
  const t = Date.now(); const r = simulate(JSON.parse(JSON.stringify(cfg)), uni);
  runs.push({ id: `${cid}-${uid}`, cfg: cname, uni: uname, ...r });
  const f = x => x ? `CAGR ${(x.cagr * 100).toFixed(1)} %, Sharpe ${x.sharpe.toFixed(2)}, maxDD ${(x.maxdd * 100).toFixed(0)} %` : "–";
  console.log(`${cname} / ${uname} (${((Date.now() - t) / 1000).toFixed(0)} s)\n  strategi: ${f(r.strat.full)}\n  index:    ${f(r.bench.full)}`);
}
fs.writeFileSync(OUT, JSON.stringify({
  generated: new Date().toISOString().slice(0, 16).replace("T", " "), dataFrom: D[0], dataTo: D[nD - 1], start: START, oosStart: OOS, stocks: ctx.stocks.length,
  assumptions: { capital: CAPITAL, maxPositions: MAXPOS, spread: "0,10 % (över 10 mdr), 0,30 % (1–10 mdr), 1,0 % (under 1 mdr) per affär", fx: "0,25 % växling för norska aktier", courtage: "Avanzas billigaste klass per affär" },
  runs,
}));
console.log(`Klart på ${((Date.now() - t0) / 1000).toFixed(0)} s -> ${OUT}`);
