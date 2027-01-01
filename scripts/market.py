"""시장 체온계 + 히트맵 (미국 S&P500 / 코스피 / ETF)."""
from __future__ import annotations

import math

import numpy as np
import pandas as pd

from common import download_closes, load_config, market_cap, pct, read_json, write_json

US_INDICES = [
    ("^GSPC", "S&P 500"), ("^IXIC", "나스닥"), ("^DJI", "다우"), ("^RUT", "러셀2000"),
    ("^VIX", "VIX"), ("^TNX", "미 10년물"), ("DX-Y.NYB", "달러지수"), ("CL=F", "WTI"),
    ("GC=F", "금"), ("BTC-USD", "비트코인"),
]
KR_INDICES = [
    ("^KS11", "코스피"), ("^KQ11", "코스닥"), ("KRW=X", "원/달러"), ("^KS200", "코스피200"),
]


def rsi(series: pd.Series, n: int = 14) -> float | None:
    s = series.dropna()
    if len(s) < n + 1:
        return None
    d = s.diff().dropna()
    up = d.clip(lower=0).ewm(alpha=1 / n, adjust=False).mean()
    dn = (-d.clip(upper=0)).ewm(alpha=1 / n, adjust=False).mean()
    rs = up.iloc[-1] / dn.iloc[-1] if dn.iloc[-1] else math.inf
    return float(100 - 100 / (1 + rs))


def scale(x, lo, hi):
    """x를 lo→0점, hi→100점으로 선형 변환 (범위 밖은 잘라냄)."""
    if x is None:
        return None
    v = (x - lo) / (hi - lo) * 100
    return float(max(0, min(100, v)))


def index_snapshot(closes: pd.DataFrame, pairs) -> list[dict]:
    out = []
    for t, name in pairs:
        if t not in closes:
            continue
        s = closes[t].dropna()
        if len(s) < 2:
            continue
        last = float(s.iloc[-1])
        out.append({
            "ticker": t, "name": name, "last": last,
            "chg1d": pct(last, float(s.iloc[-2])),
            "chg1w": pct(last, float(s.iloc[-6])) if len(s) > 6 else None,
            "spark": [round(float(v), 4) for v in s.iloc[-30:]],
        })
    return out


def breadth(closes: pd.DataFrame, tickers: list[str], window: int = 50) -> float | None:
    cnt = above = 0
    for t in tickers:
        if t not in closes:
            continue
        s = closes[t].dropna()
        if len(s) < window:
            continue
        cnt += 1
        if s.iloc[-1] > s.iloc[-window:].mean():
            above += 1
    return above / cnt * 100 if cnt else None


def thermo_block(idx: pd.Series, breadth_pct, vol_value=None, vol_kind="VIX") -> dict:
    """지수 하나로 체온(0=극도의 공포, 100=과열) 계산."""
    s = idx.dropna()
    last = float(s.iloc[-1])
    hi52 = float(s.iloc[-252:].max())
    ma200 = float(s.iloc[-200:].mean())
    r = rsi(s)
    from_high = pct(last, hi52)
    vs200 = pct(last, ma200)
    mom20 = pct(last, float(s.iloc[-21])) if len(s) > 21 else None

    parts = [
        {"key": "rsi", "label": "RSI(14)", "value": r, "unit": "", "score": scale(r, 25, 80),
         "note": "70 이상 과매수 · 30 이하 과매도"},
        {"key": "from_high", "label": "52주 고점 대비", "value": from_high, "unit": "%", "score": scale(from_high, -20, 0),
         "note": "고점에 가까울수록 뜨거움"},
        {"key": "vs200", "label": "200일선 이격", "value": vs200, "unit": "%", "score": scale(vs200, -10, 15),
         "note": "+10% 이상은 과열 구간"},
        {"key": "mom20", "label": "20일 수익률", "value": mom20, "unit": "%", "score": scale(mom20, -10, 10),
         "note": "최근 한 달 상승 속도"},
        {"key": "breadth", "label": "50일선 위 종목", "value": breadth_pct, "unit": "%", "score": scale(breadth_pct, 20, 85),
         "note": "히트맵 종목 중 비율 · 시장의 폭"},
    ]
    if vol_value is not None:
        parts.append({"key": "vol", "label": vol_kind, "value": vol_value, "unit": "",
                      "score": scale(-vol_value, -35, -12), "note": "낮을수록 안도 · 30 이상 공포"})
    scores = [p["score"] for p in parts if p["score"] is not None]
    temp = round(sum(scores) / len(scores), 1) if scores else None
    return {"temp": temp, "label": temp_label(temp), "parts": parts}


def thermo_series(idx: pd.Series, members: pd.DataFrame, vol: pd.Series | None = None) -> pd.Series:
    """날짜별 체온을 한꺼번에 계산 (thermo_block 과 같은 기준). 과거 추이 그래프를 채우는 데 사용."""
    s = idx.dropna()
    d = s.diff()
    up = d.clip(lower=0).ewm(alpha=1 / 14, adjust=False).mean()
    dn = (-d.clip(upper=0)).ewm(alpha=1 / 14, adjust=False).mean()
    r = 100 - 100 / (1 + up / dn.replace(0, np.nan))
    from_high = (s / s.rolling(252, min_periods=252).max() - 1) * 100
    vs200 = (s / s.rolling(200, min_periods=200).mean() - 1) * 100
    mom20 = (s / s.shift(20) - 1) * 100
    m = members.reindex(s.index).ffill(limit=3)
    ma50 = m.rolling(50, min_periods=50).mean()
    valid = ma50.notna() & m.notna()
    br = ((m > ma50) & valid).sum(axis=1) / valid.sum(axis=1).replace(0, np.nan) * 100

    def sc(x, lo, hi):
        return ((x - lo) / (hi - lo) * 100).clip(0, 100)

    parts = [sc(r, 25, 80), sc(from_high, -20, 0), sc(vs200, -10, 15), sc(mom20, -10, 10), sc(br, 20, 85)]
    if vol is not None:
        parts.append(sc(-vol.reindex(s.index).ffill(limit=3), -35, -12))
    return pd.concat(parts, axis=1).mean(axis=1, skipna=True).round(1)


def temp_label(t):
    if t is None:
        return "데이터 없음"
    if t < 20:
        return "저체온 · 극도의 공포"
    if t < 40:
        return "서늘함 · 경계"
    if t < 60:
        return "정상 체온"
    if t < 80:
        return "미열 · 낙관"
    return "고열 · 과열 주의"


def heatmap_block(closes: pd.DataFrame, sectors: dict, names: dict, groups: dict, caps: dict) -> list[dict]:
    tag = {t: g for g, ts in groups.items() for t in ts}
    tiles = []
    for sector, tickers in sectors.items():
        for t in tickers:
            if t not in closes:
                continue
            s = closes[t].dropna()
            if len(s) < 2:
                continue
            last = float(s.iloc[-1])
            tiles.append({
                "t": t, "name": names.get(t, t.replace(".KS", "").replace(".KQ", "")), "sector": sector,
                "cap": caps.get(t) or 1.0, "last": last, "group": tag.get(t),
                "d1": pct(last, float(s.iloc[-2])),
                "w1": pct(last, float(s.iloc[-6])) if len(s) > 6 else None,
                "m1": pct(last, float(s.iloc[-22])) if len(s) > 22 else None,
            })
    return tiles


def index_tiles(closes: pd.DataFrame, tickers: list[str], info: dict, tag: dict) -> list[dict]:
    """지수 히트맵 타일: 섹터(한글) > 업종(GICS 세부업종) > 종목, 크기 = 주식수 × 최신가."""
    from index_map import sector_ko
    tiles = []
    for t in tickers:
        if t not in closes:
            continue
        s = closes[t].dropna()
        if len(s) < 2:
            continue
        i = info.get(t, {})
        last = float(s.iloc[-1])
        cap = (i.get("shares") or 0) * last
        tiles.append({
            "t": t, "name": i.get("name", t), "sector": sector_ko(i.get("sector", "")), "ind": i.get("ind") or None,
            "cap": cap or 1.0, "last": last, "group": tag.get(t),
            "d1": pct(last, float(s.iloc[-2])),
            "w1": pct(last, float(s.iloc[-6])) if len(s) > 6 else None,
            "m1": pct(last, float(s.iloc[-22])) if len(s) > 22 else None,
        })
    return merge_dual_class(tiles)


# 한 회사가 주식 종류별로 두 번 상장된 경우: 대표 종목 하나로 합침 (파인비즈 방식)
DUAL_CLASS = {"GOOG": "GOOGL", "FOX": "FOXA", "NWS": "NWSA"}


def merge_dual_class(tiles: list[dict]) -> list[dict]:
    by = {t["t"]: t for t in tiles}
    out = []
    for t in tiles:
        main = DUAL_CLASS.get(t["t"])
        if main and main in by:
            m = by[main]
            # 야후 주식수가 회사 전체 기준인 경우가 있어 합산하면 두 배가 됨 → 큰 값만 사용
            m["cap"] = max(m["cap"], t["cap"])
            m["alt"] = t["t"]
            continue
        out.append(t)
    return out


def get_caps(tickers: list[str], prev: dict) -> dict:
    """시가총액은 매번 받지 않고 이전 값을 재사용 (월요일·첫 실행만 갱신)."""
    from common import now_kst
    refresh = now_kst().weekday() == 0 or not prev
    caps = dict(prev or {})
    for t in tickers:
        if refresh or not caps.get(t) or caps.get(t, 0) <= 1:
            mc = market_cap(t)
            if mc:
                caps[t] = mc
    return caps


def run(which: str = "all"):
    """which: 'us' | 'kr' | 'all'"""
    uni = load_config("universe.json")
    wl = load_config("watchlist.json")
    groups = wl["groups"]
    names = {**uni.get("kospi_names", {}), **wl.get("names", {})}

    import index_map
    hm = index_map.members()
    lists, info = hm["lists"], hm["info"]
    sp = lists.get("sp500") or [t for ts in uni["sp500"].values() for t in ts]
    us_all = sorted({t for v in lists.values() for t in v} | set(sp))
    kp = [t for ts in uni["kospi"].values() for t in ts]
    etf = [t for ts in uni["etf"].values() for t in ts]
    extra = [t for ts in groups.values() for t in ts] + wl.get("btc_related", [])
    idx = [t for t, _ in US_INDICES + KR_INDICES]

    print("· 시세 다운로드")
    closes = download_closes(us_all + kp + etf + extra + idx, period="2y")  # 체온 추이 재계산에 2년치 필요
    if closes.empty:
        raise RuntimeError("시세를 받지 못했습니다")
    # 마지막 행이 대부분 비어 있으면(한쪽 시장만 열린 날) 종목별 dropna로 처리되므로 그대로 둠

    prev = read_json("heatmap.json") or {}
    caps = get_caps(kp + etf, {k: v for k, v in prev.get("caps", {}).items() if k in set(kp + etf)})

    old_t = read_json("thermometer.json") or {}
    vix = closes["^VIX"].dropna().iloc[-1] if "^VIX" in closes else None
    thermo = {
        "us": old_t.get("us"), "kr": old_t.get("kr"),
    }
    if which in ("us", "all") and "^GSPC" in closes:
        thermo["us"] = {
            **thermo_block(closes["^GSPC"], breadth(closes, sp), float(vix) if vix is not None else None, "VIX"),
            "indices": index_snapshot(closes, US_INDICES),
            "asof": str(closes["^GSPC"].dropna().index[-1].date()),
        }
    if which in ("kr", "all") and "^KS11" in closes:
        thermo["kr"] = {
            **thermo_block(closes["^KS11"], breadth(closes, kp)),
            "indices": index_snapshot(closes, KR_INDICES),
            "asof": str(closes["^KS11"].dropna().index[-1].date()),
        }
    # 추이: 과거 시세로 날짜별 체온을 다시 계산해 최근 약 4개월을 채움 (오늘 값은 방금 계산한 체온)
    from common import now_kst
    hist_map: dict[str, dict] = {}
    try:
        if "^GSPC" in closes:
            us_s = thermo_series(closes["^GSPC"], closes[[t for t in sp if t in closes]],
                                 closes["^VIX"] if "^VIX" in closes else None)
            for dt, v in us_s.dropna().iloc[-100:].items():
                hist_map.setdefault(str(dt.date()), {})["us"] = float(v)
        if "^KS11" in closes:
            kr_s = thermo_series(closes["^KS11"], closes[[t for t in kp if t in closes]])
            for dt, v in kr_s.dropna().iloc[-100:].items():
                hist_map.setdefault(str(dt.date()), {})["kr"] = float(v)
    except Exception as e:
        print(f"  ! 체온 추이 재계산 실패: {e}")
    if not hist_map:  # 재계산이 안 되면 기존 기록 유지
        for r in old_t.get("history", []):
            hist_map[str(r.get("at", ""))[:10]] = {k: r.get(k) for k in ("us", "kr")}
    today = now_kst().date().isoformat()
    cur = hist_map.setdefault(today, {})
    for k in ("us", "kr"):
        if (thermo.get(k) or {}).get("asof") == today or k not in cur:
            if (thermo.get(k) or {}).get("temp") is not None and (thermo[k].get("asof") == today):
                cur[k] = thermo[k]["temp"]
    if not cur:
        hist_map.pop(today)
    thermo["history"] = [{"at": f"{d}T12:00+09:00", "us": v.get("us"), "kr": v.get("kr")}
                         for d, v in sorted(hist_map.items())][-130:]
    write_json("thermometer.json", thermo)

    tag = {t: g for g, ts in groups.items() for t in ts}
    heat = {
        "caps": caps,
        "sp500": index_tiles(closes, lists.get("sp500", []), info, tag) if lists.get("sp500")
                 else heatmap_block(closes, uni["sp500"], names, groups, caps),
        "dow": index_tiles(closes, lists.get("dow", []), info, tag),
        "ndx": index_tiles(closes, lists.get("ndx", []), info, tag),
        "kospi": heatmap_block(closes, uni["kospi"], names, groups, caps),
        "etf": heatmap_block(closes, uni["etf"], names, groups, caps),
    }
    write_json("heatmap.json", heat)

    # 관심종목 시세 (캘린더·실적·BTC 섹션에서 사용)
    quotes = {}
    for t in set(extra):
        if t in closes:
            s = closes[t].dropna()
            if len(s) >= 2:
                quotes[t] = {"last": float(s.iloc[-1]), "d1": pct(float(s.iloc[-1]), float(s.iloc[-2])),
                             "w1": pct(float(s.iloc[-1]), float(s.iloc[-6])) if len(s) > 6 else None}
    write_json("quotes.json", {"quotes": quotes, "names": names, "groups": groups})
    return thermo
