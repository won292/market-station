"""히트맵용 지수 구성: S&P 500 · 다우 30 · 나스닥 100.

종목마다 GICS 섹터·세부업종(파인비즈처럼 섹터 > 업종 > 종목으로 묶기 위함)과 상장주식수(시가총액 계산용)를
site/data/heatmap_members.json 에 캐시합니다. 구성종목은 위키백과에서 매 실행 시도하고(실패하면 캐시 사용),
주식수는 월요일·처음 보는 종목만 새로 받습니다. 시가총액 = 주식수 × 최신 가격이라 장중에도 크기가 따라 움직입니다.
"""
from __future__ import annotations

import io
import urllib.request

import pandas as pd

from common import now_kst, read_json, write_json

UA = {"User-Agent": "market-station/1.0 (personal market board; https://github.com/won292/market-station)"}
# 위키 표를 못 받을 때 쓰는 다우 30 예비 목록 (2024-11 구성 기준)
DOW_FALLBACK = ["AAPL", "AMGN", "AMZN", "AXP", "BA", "CAT", "CRM", "CSCO", "CVX", "DIS", "GS", "HD", "HON", "IBM",
                "JNJ", "JPM", "KO", "MCD", "MMM", "MRK", "MSFT", "NKE", "NVDA", "PG", "SHW", "TRV", "UNH", "V", "VZ", "WMT"]
CACHE = "heatmap_members.json"

SECTOR_KO = {
    "Information Technology": "기술", "Communication Services": "커뮤니케이션",
    "Consumer Discretionary": "임의소비재", "Consumer Staples": "필수소비재",
    "Financials": "금융", "Health Care": "헬스케어", "Industrials": "산업재",
    "Energy": "에너지", "Utilities": "유틸리티", "Materials": "소재", "Real Estate": "부동산",
    # 야후 분류 (위키에 없는 종목 보충용)
    "Technology": "기술", "Consumer Cyclical": "임의소비재", "Consumer Defensive": "필수소비재",
    "Financial Services": "금융", "Healthcare": "헬스케어", "Basic Materials": "소재",
}


def _html(url: str) -> str:
    import time
    last = None
    for attempt in range(3):  # 위키백과가 연속 요청을 잠시 막는 경우 대비
        try:
            req = urllib.request.Request(url, headers=UA)
            with urllib.request.urlopen(req, timeout=30) as r:
                return r.read().decode("utf-8", "replace")
        except Exception as e:
            last = e
            time.sleep(4 * (attempt + 1))
    raise last


def _yahoo(t) -> str:
    return str(t).strip().replace(".", "-")


def _col(df, *keys):
    for c in df.columns:
        name = " ".join(map(str, c)) if isinstance(c, tuple) else str(c)
        if any(k.lower() in name.lower() for k in keys):
            return c
    return None


def _table(url: str, need=("Symbol", "Ticker"), min_rows=25):
    for t in pd.read_html(io.StringIO(_html(url))):
        tk = _col(t, *need)
        if tk is not None and len(t) >= min_rows:
            return t, tk
    raise ValueError("구성종목 표를 찾지 못함")


def _rows(t, tk, name_keys=("Security", "Company")):
    nm = _col(t, *name_keys)
    sc = _col(t, "GICS Sector")
    si = _col(t, "GICS Sub-Industry", "GICS Sub Industry")
    out = {}
    for _, r in t.iterrows():
        sym = _yahoo(r[tk])
        if not sym or sym == "nan":
            continue
        out[sym] = {
            "name": str(r[nm]) if nm is not None else sym,
            "sector": str(r[sc]) if sc is not None and pd.notna(r[sc]) else "",
            "ind": str(r[si]) if si is not None and pd.notna(r[si]) else "",
        }
    return out


def fetch_lists() -> dict:
    res = {}
    try:
        t, tk = _table("https://en.wikipedia.org/wiki/List_of_S%26P_500_companies", ("Symbol",), 450)
        res["sp500"] = _rows(t, tk)
    except Exception as e:
        print(f"  ! S&P 500 구성 실패: {e}")
    import time
    time.sleep(2)
    try:
        t, tk = _table("https://en.wikipedia.org/wiki/Nasdaq-100", ("Ticker", "Symbol"), 90)
        res["ndx"] = _rows(t, tk, ("Company", "Security"))
    except Exception as e:
        print(f"  ! 나스닥100 구성 실패: {e}")
    time.sleep(2)
    try:
        t, tk = _table("https://en.wikipedia.org/wiki/Dow_Jones_Industrial_Average", ("Symbol",), 28)
        res["dow"] = _rows(t.head(30), tk, ("Company",))
    except Exception as e:
        print(f"  ! 다우30 구성 실패: {e}")
    ok = {"sp500": 480, "ndx": 95, "dow": 29}
    return {k: v for k, v in res.items() if len(v) >= ok[k]}


def _yahoo_info(t: str):
    import yfinance as yf
    try:
        i = yf.Ticker(t).info or {}
        return i.get("sector") or "", i.get("industry") or "", i.get("shortName") or ""
    except Exception:
        return "", "", ""


def _shares(t: str):
    """(상장주식수, 거래소 코드) — 거래소는 네이버페이 증권 링크용 (NMS=나스닥, NYQ=뉴욕 등)."""
    import yfinance as yf
    try:
        fi = yf.Ticker(t).fast_info
        v = fi.get("shares") if hasattr(fi, "get") else fi.shares
        ex = fi.get("exchange") if hasattr(fi, "get") else fi.exchange
        return (float(v) if v else None), (str(ex) if ex else None)
    except Exception:
        return None, None


NASDAQ = {"NMS", "NGM", "NCM", "NAS", "NASDAQ"}
AMEX = {"ASE", "AMEX", "PCX", "BTS", "NYSEARCA"}


def naver_code(t: str, exch: str | None) -> str:
    """네이버페이 증권 해외종목 코드: 나스닥은 .O, 아멕스·아카는 .K, 뉴욕은 접미사 없음. BRK-B → BRKb."""
    base = t.split("-")[0] + (t.split("-")[1].lower() if "-" in t else "")
    if exch in NASDAQ:
        return base + ".O"
    if exch in AMEX:
        return base + ".K"
    return base


def members() -> dict:
    """{'lists': {'sp500': [...], 'dow': [...], 'ndx': [...]}, 'info': {티커: {...}}} 반환 및 캐시 갱신."""
    cache = read_json(CACHE) or {}
    lists = {k: list(v) for k, v in (cache.get("lists") or {}).items()}
    info: dict = dict(cache.get("info") or {})

    fresh = fetch_lists()
    for key, rows in fresh.items():
        lists[key] = list(rows)
        for sym, r in rows.items():
            cur = info.setdefault(sym, {})
            cur.setdefault("name", r["name"])
            if key == "sp500" or not cur.get("sector"):  # GICS(S&P 표) 우선
                if r["sector"]:
                    cur["sector"], cur["name"] = r["sector"], r["name"]
                if r["ind"]:
                    cur["ind"] = r["ind"]
            elif r["ind"] and not cur.get("ind"):
                cur["ind"] = r["ind"]

    # 표를 한 번도 못 받은 지수는 예비 목록 사용
    if not lists.get("ndx"):
        hl = read_json("index_members.json") or {}
        if len(hl.get("ndx", [])) >= 95:
            lists["ndx"] = [r[0] for r in hl["ndx"]]
            print("  · 나스닥100: 신고가 메뉴의 구성종목 목록 사용")
    if not lists.get("dow"):
        lists["dow"] = list(DOW_FALLBACK)
        print("  · 다우30: 예비 목록 사용")

    want = sorted({t for v in lists.values() for t in v})
    # 섹터·업종이 빈 종목은 야후로 한 번만 보충
    from concurrent.futures import ThreadPoolExecutor
    need = [t for t in want if not info.setdefault(t, {}).get("sector") or not info[t].get("ind")]
    with ThreadPoolExecutor(8) as ex:
        for t, (s, i, n) in zip(need, ex.map(_yahoo_info, need)):
            c = info[t]
            c["sector"] = c.get("sector") or s or "기타"
            c["ind"] = c.get("ind") or i or c["sector"]
            c["name"] = c.get("name") or n or t
    # 주식수: 월요일이거나 없는 종목만
    monday = now_kst().weekday() == 0 and cache.get("shares_day") != now_kst().date().isoformat()
    n_new = 0
    todo = [t for t in want if monday or not info[t].get("shares") or not info[t].get("exch")]
    with ThreadPoolExecutor(8) as ex:
        for t, (sh, exch) in zip(todo, ex.map(_shares, todo)):
            if sh:
                info[t]["shares"] = sh
                n_new += 1
            if exch:
                info[t]["exch"] = exch
    out = {"_설명": "히트맵 구성종목·업종·주식수 캐시 (자동 생성)", "lists": lists,
           "info": {t: info[t] for t in want}}
    out["shares_day"] = now_kst().date().isoformat() if monday else cache.get("shares_day")
    write_json(CACHE, out)
    # 화면에서 종목 링크를 네이버페이 증권으로 보낼 때 쓰는 코드표
    write_json("naver_codes.json", {"codes": {t: naver_code(t, info[t].get("exch")) for t in want if info[t].get("exch")}})
    print(f"  히트맵 구성: S&P500 {len(lists.get('sp500', []))} · 다우 {len(lists.get('dow', []))} · "
          f"나스닥100 {len(lists.get('ndx', []))} · 주식수 갱신 {n_new}")
    return out


def sector_ko(s: str) -> str:
    return SECTOR_KO.get(s, s or "기타")
