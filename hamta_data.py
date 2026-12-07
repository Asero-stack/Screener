#!/usr/bin/env python3
"""
hamta_data.py - hamtar data till den nordiska aktiescreenern.

Kor:  python3 hamta_data.py
(Kors automatiskt varje vardag av GitHub Actions, se README.md.)
Krav: pip install yfinance pandas requests

Skriptet skapar filen screener_data.json som du laddar in i screeningsidan.
Kor det efter borsstangning (t.ex. 18:00) varje vardag, eller minst varje fredag.

Kallor:
  - Yahoo Finance (yfinance): kurser, rapporter, rapportdatum, sektor, borsvarde
  - FRED: industriproduktion och KPI (USA + Sverige) for makrofasen
  - Finansinspektionens insynsregister: insiderhandel i svenska bolag

Universum: hamtas automatiskt via Yahoos screener (alla bolag pa Stockholm,
Oslo, Kopenhamn och Helsingfors, alla storlekar). Vill du styra listan sjalv: skapa tickers.txt i samma mapp med
en Yahoo-ticker per rad (t.ex. VOLV-B.ST, EQNR.OL, NOVO-B.CO, NOKIA.HE).
"""

import csv
import io
import json
import math
import re
import sys
import time
import unicodedata
from datetime import date, datetime, timedelta
from pathlib import Path

try:
    import pandas as pd
    import requests
    import yfinance as yf
except ImportError:
    sys.exit("Saknar paket. Kor: pip install yfinance pandas requests")

MIN_MCAP_SEK = 0  # alla storlekar
HISTORY = "2y"
OUT = Path(__file__).with_name("screener_data.json")
TICKER_FILE = Path(__file__).with_name("tickers.txt")

# Alla bolag pa Stockholm, Oslo, Kopenhamn och Helsingfors (inkl. First North / Euronext Growth)
EXCHANGES = {"STO": ("SE", "Stockholm"), "OSL": ("NO", "Oslo"),
             "CPH": ("DK", "Kopenhamn"), "HEL": ("FI", "Helsingfors")}
SUFFIX = {".ST": ("SE", "Stockholm"), ".OL": ("NO", "Oslo"),
          ".CO": ("DK", "Kopenhamn"), ".HE": ("FI", "Helsingfors")}
KEEP_DAYS = 420          # handelsdagar som sparas (rackar for 12 man momentum + 27 veckors signalhistorik)
FUND_CACHE = Path(__file__).with_name("fund_cache.json")
FUND_MAX_AGE_DAYS = 6    # bolagsinfo/rapporter hamtas om hogst en gang i veckan

# FRED-serier. For svensk inflation provas HICP forst (uppdateras lopande),
# sedan den gamla serien som slutar mars 2025.
FRED = {
    "g_us": ["INDPRO"],
    "g_se": ["SWEPRINTO01GYSAM", "SWEPROINDMISMEI"],
    "i_us": ["CPIAUCSL"],
    "i_se": ["CP0000SEM086NEST", "SWECPIALLMINMEI"],
}


def log(*a):
    print(*a, flush=True)


def num(x, digits=6):
    try:
        x = float(x)
    except (TypeError, ValueError):
        return None
    if math.isnan(x) or math.isinf(x):
        return None
    return float(f"{x:.{digits}g}")


# ---------------------------------------------------------------- universum
def universe():
    if TICKER_FILE.exists():
        tickers = [l.strip() for l in TICKER_FILE.read_text().splitlines()
                   if l.strip() and not l.startswith("#")]
        log(f"Universum fran tickers.txt: {len(tickers)} tickers")
        return tickers
    tickers = []
    try:
        from yfinance import EquityQuery
        for ex in EXCHANGES:
            offset = 0
            while True:
                q = EquityQuery("eq", ["exchange", ex])
                res = yf.screen(q, offset=offset, size=250,
                                sortField="intradaymarketcap", sortAsc=False)
                quotes = res.get("quotes", [])
                tickers += [r["symbol"] for r in quotes if r.get("symbol")]
                if len(quotes) < 250:
                    break
                offset += 250
                time.sleep(1)
            log(f"  {ex}: totalt {len(tickers)} hittills")
    except Exception as e:  # noqa
        sys.exit(f"Kunde inte hamta universum fran Yahoo ({e}).\n"
                 "Skapa tickers.txt med en ticker per rad och kor igen.")
    return sorted({t for t in tickers if any(t.endswith(x) for x in SUFFIX)})


# ---------------------------------------------------------------- valutor
def fx_to_sek():
    rates = {"SEK": 1.0}
    pairs = {c: f"{c}SEK=X" for c in ["NOK", "DKK", "EUR", "USD", "GBP", "CHF"]}
    df = yf.download(list(pairs.values()), period="10d", progress=False,
                     auto_adjust=True, group_by="ticker")
    for c, p in pairs.items():
        try:
            rates[c] = float(df[p]["Close"].dropna().iloc[-1])
        except Exception:
            pass
    # Yahoo anger ibland priser i ore/cent (GBp, ILA)
    return rates


# ---------------------------------------------------------------- kurser
def prices(tickers):
    out = {}
    for i in range(0, len(tickers), 80):
        chunk = tickers[i:i + 80]
        log(f"Kurser {i + 1}-{i + len(chunk)} av {len(tickers)}")
        df = yf.download(chunk, period=HISTORY, interval="1d", progress=False,
                         auto_adjust=True, group_by="ticker", threads=True)
        for t in chunk:
            try:
                d = df[t] if len(chunk) > 1 else df
                d = d.dropna(subset=["Close"])
                if len(d) > 20:
                    out[t] = d
            except Exception:
                pass
        time.sleep(1)
    return out


# ---------------------------------------------------------------- rapporter
def rows(df, names):
    if df is None or df.empty:
        return None
    for n in names:
        if n in df.index:
            return df.loc[n]
    return None


def statements(tk, quarterly):
    df = tk.quarterly_income_stmt if quarterly else tk.income_stmt
    rev = rows(df, ["Total Revenue", "Operating Revenue"])
    ebit = rows(df, ["Operating Income", "EBIT", "Total Operating Income As Reported"])
    ni = rows(df, ["Net Income", "Net Income Common Stockholders"])
    if rev is None:
        return []
    out = []
    for col in df.columns:
        out.append([pd.Timestamp(col).strftime("%Y-%m-%d"),
                    num(rev.get(col)),
                    num(ebit.get(col)) if ebit is not None else None,
                    num(ni.get(col)) if ni is not None else None])
    out.sort(key=lambda r: r[0])
    return out


def earnings_info(tk):
    """(tidigare rapportdatum, nasta rapportdatum eller None)"""
    past, nxt = [], None
    try:
        ed = tk.get_earnings_dates(limit=24)
        if ed is not None and not ed.empty:
            today = pd.Timestamp.now(tz=ed.index.tz)
            past = sorted({d.strftime("%Y-%m-%d") for d in ed.index if d <= today})
            fut = sorted(d for d in ed.index if d > today)
            nxt = fut[0].strftime("%Y-%m-%d") if fut else None
    except Exception:
        pass
    if not nxt:
        try:
            cal = tk.calendar or {}
            ds = cal.get("Earnings Date") or []
            fut = sorted(str(d)[:10] for d in ds if str(d)[:10] > date.today().isoformat())
            nxt = fut[0] if fut else None
        except Exception:
            pass
    return past, nxt


def earnings_dates(tk):
    return earnings_info(tk)[0]


def attach_publish_dates(periods, edates, lag):
    """Faktiskt rapportdatum = forsta rapportdag efter periodens slut (inom 120 d)."""
    for p in periods:
        end = datetime.strptime(p[0], "%Y-%m-%d").date()
        pub = None
        for e in edates:
            ed = datetime.strptime(e, "%Y-%m-%d").date()
            if end < ed <= end + timedelta(days=120):
                pub = e
                break
        p.append(pub)  # None => sidan anvander schablonen 45/75 dagar
    return periods


# ---------------------------------------------------------------- insider (FI)
def norm_name(s):
    s = unicodedata.normalize("NFKD", s or "").encode("ascii", "ignore").decode().lower()
    s = re.sub(r"\(publ\)|\bab\b|\basa\b|\boyj\b|\ba/s\b|\bholding\b|\bgroup\b|\bclass [ab]\b|\bser\. ?[ab]\b", " ", s)
    return re.sub(r"[^a-z0-9]", "", s)


def fi_insider(days=200):
    frm = (date.today() - timedelta(days=days)).isoformat()
    to = date.today().isoformat()
    url = ("https://marknadssok.fi.se/Publiceringsklient/sv-SE/Search/Search"
           "?SearchFunctionType=Insyn&Utgivare=&PersonILedandeSt%C3%A4llningNamn="
           f"&Transaktionsdatum.From={frm}&Transaktionsdatum.To={to}"
           "&Publiceringsdatum.From=&Publiceringsdatum.To=&button=export")
    try:
        r = requests.get(url, timeout=120, headers={"User-Agent": "Mozilla/5.0"})
        r.raise_for_status()
    except Exception as e:
        log(f"  FI-insiderdata kunde inte hamtas ({e}); svenska bolag far insiderbetyg 3.")
        return []
    raw = r.content
    text = None
    for enc in ("utf-16", "utf-8-sig", "latin-1"):
        try:
            text = raw.decode(enc)
            if ";" in text[:2000]:
                break
        except Exception:
            continue
    if not text:
        return []
    reader = csv.reader(io.StringIO(text), delimiter=";")
    header = next(reader, [])
    idx = {h.strip().lower(): i for i, h in enumerate(header)}

    def col(*keys):
        for k in keys:
            for h, i in idx.items():
                if k in h:
                    return i
        return None

    c_issuer, c_char, c_date = col("emittent", "utgivare"), col("karakt"), col("transaktionsdatum")
    c_vol, c_price, c_cur = col("volym"), col("pris"), col("valuta")
    c_prog, c_status = col("aktieprogram"), col("status")
    out = []
    for row in reader:
        try:
            if c_status is not None and "makuler" in row[c_status].lower():
                continue
            if c_prog is not None and row[c_prog].strip().lower() == "ja":
                continue
            ch = row[c_char].lower()
            sign = 1 if "förvärv" in ch or "forvarv" in ch else -1 if "avyttring" in ch else 0
            if not sign:
                continue
            vol = float(row[c_vol].replace(" ", "").replace(",", "."))
            price = float(row[c_price].replace(" ", "").replace(",", "."))
            out.append({"issuer": norm_name(row[c_issuer]), "date": row[c_date][:10],
                        "value": sign * vol * price, "cur": row[c_cur].strip().upper() if c_cur is not None else "SEK",
                        "buy": sign > 0})
        except Exception:
            continue
    log(f"  FI-insidertransaktioner: {len(out)}")
    return out


def yahoo_insider(tk, rate_to_sek):
    try:
        df = tk.insider_transactions
        if df is None or df.empty:
            return []
        out = []
        for _, r in df.iterrows():
            txt = str(r.get("Text", "")).lower()
            sign = 1 if ("purchase" in txt or "buy" in txt) else -1 if "sale" in txt else 0
            if not sign or pd.isna(r.get("Value")):
                continue
            d = pd.Timestamp(r.get("Start Date")).strftime("%Y-%m-%d")
            out.append([d, num(sign * float(r["Value"]) * rate_to_sek), sign > 0])
        return out
    except Exception:
        return []


# ---------------------------------------------------------------- makro
def fred(series_list):
    for sid in series_list:
        try:
            r = requests.get(f"https://fred.stlouisfed.org/graph/fredgraph.csv?id={sid}", timeout=60)
            r.raise_for_status()
            rd = csv.reader(io.StringIO(r.text))
            next(rd)
            obs = [[row[0][:7], float(row[1])] for row in rd if row[1] not in (".", "")]
            if obs:
                log(f"  FRED {sid}: {len(obs)} obs, senaste {obs[-1][0]}")
                return {"id": sid, "obs": obs}
        except Exception as e:
            log(f"  FRED {sid} misslyckades: {e}")
    return None


def fetch_company(t, fx, fi):
    """Bolagsinfo, rapporter, rapportdatum och insider for ett bolag (cachas en vecka)."""
    tk = yf.Ticker(t)
    info = tk.info or {}
    cur = (info.get("currency") or "SEK").upper()
    fcur = (info.get("financialCurrency") or cur).upper()
    r_trade = fx.get(cur, 1.0)
    suf = next((s for s in SUFFIX if t.endswith(s)), None)
    country, exch = SUFFIX.get(suf, ("?", "?"))
    edates, nxt = earnings_info(tk)
    exd = info.get("exDividendDate")
    try:
        exd = datetime.utcfromtimestamp(int(exd)).strftime("%Y-%m-%d") if exd else None
    except Exception:
        exd = None
    debt, cash = info.get("totalDebt"), info.get("totalCash")
    key = norm_name(info.get("longName") or info.get("shortName") or t)
    if country == "SE":
        ins = [[x["date"], num(x["value"] * fx.get(x["cur"], 1.0)), x["buy"]]
               for x in fi if x["issuer"] and (x["issuer"] == key or
               (len(key) > 4 and (x["issuer"].startswith(key) or key.startswith(x["issuer"]))))]
    else:
        ins = yahoo_insider(tk, fx.get(fcur, 1.0))
    return {
        "t": t, "n": info.get("longName") or info.get("shortName") or t,
        "c": country, "x": exch, "sec": info.get("sector") or "",
        "cur": cur, "fcur": fcur, "fx": num(fx.get(fcur, 1.0) / r_trade if fcur != cur else 1.0),
        "mcap": info.get("marketCap"),
        "sh": num(info.get("sharesOutstanding") or info.get("impliedSharesOutstanding")),
        "nd": num((debt or 0) - (cash or 0)) if (debt is not None or cash is not None) else None,
        "q": attach_publish_dates(statements(tk, True), edates, 45),
        "y": attach_publish_dates(statements(tk, False), edates, 75),
        "er": edates, "ins": ins, "nk": key, "nx": nxt, "exd": exd,
    }


# ---------------------------------------------------------------- huvud
def main():
    log("1/6 Valutor")
    fx = fx_to_sek()
    log(f"  {fx}")

    log("2/6 Universum")
    tickers = universe()

    log("3/6 Kurser")
    px = prices(tickers)

    log("4/6 Insiderdata (FI)")
    fi = fi_insider()

    log("5/6 Bolagsinfo och rapporter (tar en stund)")
    all_dates = sorted({d.strftime("%Y-%m-%d") for df in px.values() for d in df.index[-KEEP_DAYS:]})
    dpos = {d: i for i, d in enumerate(all_dates)}
    stocks = []
    try:
        cache = json.loads(FUND_CACHE.read_text()) if FUND_CACHE.exists() else {}
    except Exception:
        cache = {}
    today = date.today().isoformat()
    for n, t in enumerate(px, 1):
        try:
            df = px[t].iloc[-KEEP_DAYS:]
            last = float(df["Close"].iloc[-1])
            ce = cache.get(t)
            fresh = ce and (date.today() - date.fromisoformat(ce["fetched"])).days <= FUND_MAX_AGE_DAYS
            vol = df["Volume"].fillna(0)
            if fresh and len(vol) > 25 and vol.iloc[-3:].max() > 2.5 * max(vol.iloc[-25:-3].mean(), 1):
                fresh = False  # ovanligt hog volym = troligen rapport, hamta om rapportdata
            if not fresh:
                ce = None
                for attempt in range(3):
                    try:
                        ce = fetch_company(t, fx, fi)
                        break
                    except Exception as e:
                        if attempt == 2:
                            raise
                        time.sleep(5 * (attempt + 1))
                ce["fetched"] = today
                cache[t] = ce
                time.sleep(0.4)
            if ce.get("c") == "SE" and fi:
                key = ce.get("nk", "")
                ce["ins"] = [[x["date"], num(x["value"] * fx.get(x["cur"], 1.0)), x["buy"]]
                             for x in fi if x["issuer"] and key and (x["issuer"] == key or
                             (len(key) > 4 and (x["issuer"].startswith(key) or key.startswith(x["issuer"]))))]
            cur = ce["cur"]
            r_trade = fx.get(cur, 1.0)
            sh = ce.get("sh")
            mcap = sh * last if sh else ce.get("mcap")
            mcap_sek = mcap * r_trade if mcap else None
            if MIN_MCAP_SEK and (not mcap_sek or mcap_sek < MIN_MCAP_SEK):
                continue
            idx = [dpos[d.strftime("%Y-%m-%d")] for d in df.index]
            stocks.append({**{k: v for k, v in ce.items() if k != "fetched"},
                "mcap": num(mcap), "mcap_sek": num(mcap_sek),
                "s0": idx[0], "di": [i - idx[0] for i in idx],
                "o": [num(v, 5) for v in df["Open"]], "h": [num(v, 5) for v in df["High"]],
                "l": [num(v, 5) for v in df["Low"]], "cl": [num(v, 5) for v in df["Close"]],
                "v": [int(v) if v == v else None for v in df["Volume"]],
            })
        except Exception as e:
            log(f"  {t}: hoppar over ({e})")
        if n % 50 == 0:
            log(f"  {n}/{len(px)} klara, {len(stocks)} i universum")
    FUND_CACHE.write_text(json.dumps(cache, separators=(",", ":"), ensure_ascii=False))

    log("6/6 Makro (FRED)")
    macro = {k: fred(v) for k, v in FRED.items()}

    try:
        from zoneinfo import ZoneInfo
        now = datetime.now(ZoneInfo("Europe/Stockholm"))
    except Exception:
        now = datetime.now()
    data = {"version": 1, "generated": now.strftime("%Y-%m-%d %H:%M"),
            "source": "yahoo", "fx": fx, "dates": all_dates, "macro": macro,
            "stocks": stocks}
    OUT.write_text(json.dumps(data, separators=(",", ":"), ensure_ascii=False))
    log(f"Klart: {len(stocks)} bolag sparade i {OUT} ({OUT.stat().st_size / 1e6:.1f} MB)")


if __name__ == "__main__":
    main()
