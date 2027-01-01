"""신고가·신저가 스크리너: S&P 500 + 나스닥100 종목 중 전일(최근 거래일)에
52주·30주 신고가를 뚫거나 52주·30주 신저가를 깬 종목을 골라 data/highs_lows.json 에 저장.
같은 시세로 거래량 급증 종목(volume_surge.py)도 함께 계산합니다.

판정 기준 (일중 고가·저가 기준, 분할·배당 반영 가격)
  52주 신고가: 당일 고가 > 직전 252거래일 최고 고가
  30주 신고가: 당일 고가 > 직전 150거래일 최고 고가
  52주 신저가: 당일 저가 < 직전 252거래일 최저 저가
  30주 신저가: 당일 저가 < 직전 150거래일 최저 저가
상장 기간이 기준보다 짧은 종목은 해당 기준에서 제외합니다.
"""
from __future__ import annotations

import io
import time
import urllib.request

import numpy as np
import pandas as pd

from common import daily_index, now_kst, read_json, us_session, write_json

WINDOWS = {"52w": 252, "30w": 150}
HIST_KEEP = 120  # 폭(breadth) 기록 보관 일수

SECTOR_KO = {
    "Information Technology": "기술", "Communication Services": "커뮤니케이션",
    "Consumer Discretionary": "임의소비재", "Consumer Staples": "필수소비재",
    "Financials": "금융", "Health Care": "헬스케어", "Industrials": "산업재",
    "Energy": "에너지", "Utilities": "유틸리티", "Materials": "소재", "Real Estate": "부동산",
    # 나스닥100 표의 ICB 분류 표기 대비
    "Technology": "기술", "Telecommunications": "커뮤니케이션", "Consumer Services": "임의소비재",
    "Consumer Goods": "필수소비재", "Consumer Staples ": "필수소비재", "Healthcare": "헬스케어",
    "Basic Materials": "소재", "Financial Services": "금융",
}

UA = {"User-Agent": "Mozilla/5.0 (market-station; github actions)"}


def _html(url: str) -> str:
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=30) as r:
        return r.read().decode("utf-8", "replace")


def _yahoo(t: str) -> str:
    return str(t).strip().replace(".", "-")


def _fetch_sp500():
    try:
        tbls = pd.read_html(io.StringIO(_html("https://en.wikipedia.org/wiki/List_of_S%26P_500_companies")))
        df = next(t for t in tbls if "Symbol" in t.columns and "GICS Sector" in t.columns)
        return [[_yahoo(s), str(n), str(g)] for s, n, g in zip(df["Symbol"], df["Security"], df["GICS Sector"])]
    except Exception as e:
        print(f"  ! S&P 500 위키 실패: {e}")
    try:
        df = pd.read_csv(io.StringIO(_html(
            "https://raw.githubusercontent.com/datasets/s-and-p-500-companies/main/data/constituents.csv")))
        return [[_yahoo(s), str(n), str(g)] for s, n, g in zip(df["Symbol"], df["Security"], df["GICS Sector"])]
    except Exception as e:
        print(f"  ! S&P 500 CSV 실패: {e}")
    return None


def _fetch_ndx():
    try:
        tbls = pd.read_html(io.StringIO(_html("https://en.wikipedia.org/wiki/Nasdaq-100")))
        for t in tbls:
            cols = {str(c).strip(): c for c in t.columns}
            tk = cols.get("Ticker") or cols.get("Symbol")
            if tk is None or len(t) < 90:
                continue
            nm = cols.get("Company") or cols.get("Security") or tk
            sc = next((cols[c] for c in cols if "Sector" in c), None)
            return [[_yahoo(a), str(b), str(c) if sc is not None else ""]
                    for a, b, c in zip(t[tk], t[nm], t[sc] if sc is not None else [""] * len(t))]
    except Exception as e:
        print(f"  ! 나스닥100 위키 실패: {e}")
    return None


def members() -> dict:
    """지수 구성종목. 새로 받으면 캐시를 갱신하고, 실패하면 캐시를 그대로 씁니다."""
    cache = read_json("index_members.json") or {"sp500": [], "ndx": []}
    sp, nd = _fetch_sp500(), _fetch_ndx()
    changed = False
    if sp and len(sp) >= 480:
        cache["sp500"], changed = sp, True
    if nd and len(nd) >= 95:
        cache["ndx"], changed = nd, True
    if changed:
        cache["updated"] = now_kst().isoformat(timespec="minutes")
        write_json("index_members.json", cache)
    print(f"  구성종목: S&P 500 {len(cache['sp500'])} · 나스닥100 {len(cache['ndx'])}")
    return cache


def download_ohlcv(tickers: list[str]) -> dict[str, pd.DataFrame]:
    import yfinance as yf

    out = {k: [] for k in ("High", "Low", "Close", "Volume")}
    for i in range(0, len(tickers), 80):
        chunk = tickers[i : i + 80]
        for attempt in range(3):
            try:
                df = yf.download(chunk, period="15mo", interval="1d", auto_adjust=True,
                                 progress=False, threads=True, group_by="column")
                for k in out:
                    out[k].append(df[k] if isinstance(df.columns, pd.MultiIndex) else df[[k]].rename(columns={k: chunk[0]}))
                break
            except Exception as e:
                print(f"  ! 다운로드 재시도 {attempt + 1}: {e}")
                time.sleep(5 * (attempt + 1))
    res = {}
    for k, frames in out.items():
        x = pd.concat(frames, axis=1) if frames else pd.DataFrame()
        res[k] = daily_index(x.loc[:, ~x.columns.duplicated()])
    return res


def _f(v, d=2):
    return None if v is None or not np.isfinite(v) else round(float(v), d)


def run():
    m = members()
    info: dict[str, dict] = {}
    for key, label in (("sp500", "S&P"), ("ndx", "NDX")):
        for t, name, sec in m[key]:
            r = info.setdefault(t, {"name": name, "sector": SECTOR_KO.get(sec, sec or "기타"), "idx": []})
            if key == "sp500":  # 섹터·이름은 GICS(S&P) 표기 우선
                r["name"], r["sector"] = name, SECTOR_KO.get(sec, sec or "기타")
            r["idx"].append(label)
    tickers = sorted(info)
    px = download_ohlcv(tickers)
    H, L, C, V = px["High"], px["Low"], px["Close"], px["Volume"]
    if C.empty:
        raise RuntimeError("시세를 받지 못했습니다")
    # 마지막 거래일: 종목 절반 이상이 값을 가진 가장 최근 날짜
    valid = C.notna().sum(axis=1)
    last = valid[valid >= len(C.columns) * 0.5].index.max()
    H, L, C, V = (x.loc[:last] for x in (H, L, C, V))
    # 장중 실행이면 오늘 봉은 진행 중 → 거래량을 경과 시간 비율로 하루치 환산
    is_open, frac, ny = us_session()
    intraday = is_open and pd.Timestamp(last).date() == ny.date()
    frac = frac if intraday else 1.0
    live = {"intraday": intraday, "progress": round(frac * 100), "asof": now_kst().isoformat(timespec="minutes")}

    lists = {"h52": [], "h30": [], "l52": [], "l30": []}
    for t in tickers:
        if t not in C.columns:
            continue
        c = C[t].dropna()
        if len(c) < 2 or c.index[-1] != last:
            continue
        h, lo = H[t].reindex(c.index), L[t].reindex(c.index)
        vol = V[t].reindex(c.index) if t in V.columns else pd.Series(dtype=float)
        hi_t, lo_t, cl, prev = h.iloc[-1], lo.iloc[-1], c.iloc[-1], c.iloc[-2]
        vr = None
        if len(vol) > 21 and vol.iloc[-51:-1].mean() > 0:
            vr = vol.iloc[-1] / frac / vol.iloc[-51:-1].mean()
        base = {"t": t, **{k: info[t][k] for k in ("name", "sector", "idx")},
                "close": _f(cl), "d1": _f((cl / prev - 1) * 100), "vr": _f(vr, 1)}
        for w, n in WINDOWS.items():
            if len(c) < n + 1:
                continue
            ph, pl = h.iloc[-n - 1 : -1].max(), lo.iloc[-n - 1 : -1].min()
            if np.isfinite(ph) and hi_t > ph:
                lists["h" + w[:2]].append({**base, "ref": _f(ph), "gap": _f((cl / ph - 1) * 100)})
            if np.isfinite(pl) and lo_t < pl:
                lists["l" + w[:2]].append({**base, "ref": _f(pl), "gap": _f((cl / pl - 1) * 100)})

    for k in lists:
        lists[k].sort(key=lambda r: (r["d1"] is None, -(r["d1"] or 0) if k[0] == "h" else (r["d1"] or 0)))
    s52h, s52l = {r["t"] for r in lists["h52"]}, {r["t"] for r in lists["l52"]}
    for r in lists["h30"]:
        r["also52"] = r["t"] in s52h
    for r in lists["l30"]:
        r["also52"] = r["t"] in s52l

    date = pd.Timestamp(last).date().isoformat()
    counts = {k: len(v) for k, v in lists.items()}
    prev = read_json("highs_lows.json") or {}
    if not prev.get("sample") and prev.get("date", "") > date:
        # 데이터가 덜 들어와 더 이전 거래일로 계산된 경우: 최신 결과를 되돌리지 않음
        raise RuntimeError(f"계산된 거래일 {date}가 기존 {prev['date']}보다 이전 — 저장하지 않음")
    hist = [x for x in prev.get("history", []) if x.get("date") != date and not prev.get("sample")]
    hist.append({"date": date, **counts})
    hist = sorted(hist, key=lambda x: x["date"])[-HIST_KEEP:]
    print(f"  {date}: 52주 신고가 {counts['h52']} · 30주 신고가 {counts['h30']} · "
          f"52주 신저가 {counts['l52']} · 30주 신저가 {counts['l30']}")
    write_json("highs_lows.json", {"date": date, "live": live, "universe": len(tickers), "counts": counts,
                                    "lists": lists, "history": hist})

    # 같은 시세로 거래량 급증 종목도 계산 (실패해도 신고가·신저가 결과는 유지)
    try:
        import volume_surge
        volume_surge.build(info, tickers, {"High": H, "Close": C, "Volume": V}, last, s52h, frac=frac, live=live)
    except Exception:
        import traceback
        traceback.print_exc()
        print("  ✗ 거래량 급증 실패 — 이전 데이터 유지")
