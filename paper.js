// paper.js - sparar veckans köplista i paper_log.json (pappershandel framåt i tiden).
// Körs av den dagliga workflowen. En post per vecka; veckans sista körning (fredag) blir kvar.
const fs = require("fs");
const E = require("./engine.js");

const data = JSON.parse(fs.readFileSync("screener_data.json", "utf8"));
const res = E.run(E.prepare(data), JSON.parse(JSON.stringify(E.DEFAULTS)));
let log = [];
try { log = JSON.parse(fs.readFileSync("paper_log.json", "utf8")); } catch (e) { log = []; }

const week = Math.floor((E.dnum(res.ds) + 3) / 7);
const entry = {
  week, ds: res.ds, generated: data.generated,
  picks: res.rows.filter(r => E.BUYISH.has(r.signal)).sort((a, b) => b.score - a.score)
    .map(r => ({ t: r.s.t, n: r.s.n, c: r.price, s: +r.score.toFixed(2), a: r.age, sig: r.signal })),
  all: Object.fromEntries(res.rows.map(r => [r.s.t, r.price])),
};
log = log.filter(e => e.week !== week);
log.push(entry);
log.sort((a, b) => a.ds < b.ds ? -1 : 1);
fs.writeFileSync("paper_log.json", JSON.stringify(log));
console.log(`Pappershandel: vecka med ${res.ds}, ${entry.picks.length} köpsignaler, ${log.length} veckor sparade`);
