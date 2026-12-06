#!/usr/bin/env python3
"""
hamta_backtest.py - hamtar lang kurshistorik (fran 2008) for backtesten.

Kors av GitHub-workflowen "Backtest". Ateranvander bolagsinfo fran den dagliga
korningens cache (fund_cache.json) och funktionerna i hamta_data.py.
Skapar backtest_data.json som backtest.js laser.

OBS: Yahoo ger bara bolag som finns i dag (overlevnadsbias) och bara ca 4 ars
rapporthistorik. Fundamenta och vardering blir darfor neutrala (3) for aren
innan dess. Se resultatsidan for vad det betyder.
"""
import json
import time
from datetime import datetime
from pathlib import Path

import yfinance as yf

import hamta_data as hd

START = "2008-06-01"
OUT = Path(__file__).with_name("backtest_data.json")


def main():
    hd.log("1/5 Valutor")
    fx = hd.fx_to_sek()

    hd.log("2/5 Universum")
    try:
        cache = json.loads(hd.FUND_CACHE.read_text()) if hd.FUND_CACHE.exists() else {}
    except Exception:
        cache = {}
    tickers = sorted(cache) if len(cache) > 100 else hd.universe()
    hd.log(f"  {len(tickers)} tickers")

    hd.log("3/5 Kurser sedan " + START)
    px = {}
    for i in range(0, len(tickers), 60):
        chunk = tickers[i:i + 60]
        hd.log(f"  {i + 1}-{i + len(chunk)} av {len(tickers)}")
        for attempt in range(3):
            try:
                df = yf.download(chunk, start=START, interval="1d", progress=False,
                                 auto_adjust=True, group_by="ticker", threads=True)
                break
            except Exception as e:
                hd.log(f"  fel ({e}), forsoker igen")
                time.sleep(10 * (attempt + 1))
        else:
            continue
        for t in chunk:
            try:
                d = (df[t] if len(chunk) > 1 else df).dropna(subset=["Close"])
                if len(d) > 300:
                    px[t] = d
            except Exception:
                pass
        time.sleep(2)

    hd.log("4/5 Insiderdata (FI, ca 3,5 ar)")
    fi = hd.fi_insider(days=1300)

    hd.log("5/5 Bolagsinfo och makro")
    all_dates = sorted({d.strftime("%Y-%m-%d") for df in px.values() for d in df.index})
    dpos = {d: i for i, d in enumerate(all_dates)}
    stocks = []
    for n, t in enumerate(px, 1):
        try:
            ce = cache.get(t)
            if not ce:
                ce = hd.fetch_company(t, fx, fi)
                time.sleep(0.4)
            if ce.get("c") == "SE" and fi:
                key = ce.get("nk", "")
                ce["ins"] = [[x["date"], hd.num(x["value"] * fx.get(x["cur"], 1.0)), x["buy"]]
                             for x in fi if x["issuer"] and key and (x["issuer"] == key or
                             (len(key) > 4 and (x["issuer"].startswith(key) or key.startswith(x["issuer"]))))]
            df = px[t]
            last = float(df["Close"].iloc[-1])
            sh = ce.get("sh")
            mcap = sh * last if sh else ce.get("mcap")
            r_trade = fx.get(ce["cur"], 1.0)
            idx = [dpos[d.strftime("%Y-%m-%d")] for d in df.index]
            stocks.append({**{k: v for k, v in ce.items() if k not in ("fetched", "nk")},
                "mcap": hd.num(mcap), "mcap_sek": hd.num(mcap * r_trade) if mcap else None,
                "s0": idx[0], "di": [i - idx[0] for i in idx],
                "o": [hd.num(v, 5) for v in df["Open"]], "h": [hd.num(v, 5) for v in df["High"]],
                "l": [hd.num(v, 5) for v in df["Low"]], "cl": [hd.num(v, 5) for v in df["Close"]],
                "v": [int(v) if v == v else None for v in df["Volume"]],
            })
        except Exception as e:
            hd.log(f"  {t}: hoppar over ({e})")
        if n % 100 == 0:
            hd.log(f"  {n}/{len(px)}")
    macro = {k: hd.fred(v) for k, v in hd.FRED.items()}
    data = {"version": 1, "generated": datetime.now().strftime("%Y-%m-%d %H:%M"), "source": "yahoo",
            "fx": fx, "dates": all_dates, "macro": macro, "stocks": stocks}
    OUT.write_text(json.dumps(data, separators=(",", ":"), ensure_ascii=False))
    hd.log(f"Klart: {len(stocks)} bolag, {len(all_dates)} dagar, {OUT.stat().st_size / 1e6:.0f} MB")


if __name__ == "__main__":
    main()
