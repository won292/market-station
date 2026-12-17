"""거래량 급증 스크리너: 신고가·신저가와 같은 종목군(S&P 500 + 나스닥100)·같은 시세로
최근 거래일 거래량이 평소보다 크게 늘어난 종목을 골라 data/volume_surge.json 에 저장.

판정 기준
  거래량 배수(RVOL) = 당일 거래량 ÷ 직전 20거래일 평균 거래량
  급증 = RVOL 2배 이상 · 종가 $5 이상 · 직전 20일 평균 거래량 50만 주 이상
  가격 방향: 등락률 +1% 이상 '상승 동반', -1% 이하 '하락 동반', 그 사이 '가격 보합'
  연속일수: 최근 거래일부터 거꾸로, 그날 거래량이 그 직전 20일 평균의 1.5배 이상이었던 날 수
  시장 전체 급증일: 종목군의 15% 이상이 동시에 급증하면 지수 리밸런싱·옵션 만기 같은
                    시장 전체 요인일 가능성이 커서 화면에 따로 표시합니다.

highs_lows.run() 이 시세를 받은 뒤 build() 를 불러 함께 저장합니다(시세를 두 번 받지 않음).
"""
from __future__ import annotations

import numpy as np
import pandas as pd

from common import read_json, write_json

AVG_N = 20          # 평균 거래량 기간
RVOL_MIN = 2.0      # 급증 기준 배수
STREAK_MIN = 1.5    # 연속일수 판정 배수
PRICE_MIN = 5.0     # 최소 주가($)
AVGVOL_MIN = 500_000
MOVE = 1.0          # 상승·하락 동반 판정 등락률(%)
BROAD_SHARE = 0.15  # 시장 전체 급증일 판정 비율
HIST_KEEP = 120
MAX_ROWS = 150


def _f(v, d=2):
    return None if v is None or not np.isfinite(v) else round(float(v), d)


def build(info: dict, tickers: list[str], px: dict[str, pd.DataFrame], last, also52: set[str],
          frac: float = 1.0, live: dict | None = None) -> dict:
    """frac: 장중이면 정규장 경과 비율(0~1). 오늘 거래량을 하루치로 환산해 배수를 계산합니다."""
    H, C, V = px["High"], px["Close"], px["Volume"]
    rows, rvols = [], []
    for t in tickers:
        if t not in C.columns or t not in V.columns:
            continue
        c = C[t].dropna()
        if len(c) < AVG_N + 2 or c.index[-1] != last:
            continue
        v = V[t].reindex(c.index).astype(float)
        h = H[t].reindex(c.index) if t in H.columns else c
        prev_avg = v.shift(1).rolling(AVG_N, min_periods=AVG_N).mean()
        ratio = v / prev_avg.replace(0, np.nan)
        if frac < 1.0:
            ratio.iloc[-1] = ratio.iloc[-1] / frac
        rv, avg = ratio.iloc[-1], prev_avg.iloc[-1]
        if not np.isfinite(rv):
            continue
        rvols.append(rv)
        cl, pv = c.iloc[-1], c.iloc[-2]
        if rv < RVOL_MIN or cl < PRICE_MIN or not (avg >= AVGVOL_MIN):
            continue
        streak = 0
        for x in ratio.iloc[::-1]:
            if np.isfinite(x) and x >= STREAK_MIN:
                streak += 1
            else:
                break
        d1 = (cl / pv - 1) * 100
        hi52 = h.iloc[-252:].max()
        rows.append({
            "t": t, **{k: info[t][k] for k in ("name", "sector", "idx")},
            "close": _f(cl), "d1": _f(d1),
            "d5": _f((cl / c.iloc[-6] - 1) * 100) if len(c) > 6 else None,
            "rvol": _f(rv, 1), "vol": int(v.iloc[-1]), "avg": int(avg),
            "dv": _f(cl * v.iloc[-1] / 1e6, 0),           # 거래대금 (백만 달러)
            "streak": streak,
            "off52": _f((cl / hi52 - 1) * 100, 1) if np.isfinite(hi52) else None,
            "kind": "up" if d1 >= MOVE else "down" if d1 <= -MOVE else "flat",
            "new52": t in also52,
        })
    rows.sort(key=lambda r: -r["rvol"])
    rows = rows[:MAX_ROWS]

    n_all = len(rvols)
    share = (sum(1 for x in rvols if x >= RVOL_MIN) / n_all) if n_all else 0
    counts = {"all": len(rows), **{k: sum(r["kind"] == k for r in rows) for k in ("up", "down", "flat")}}
    date = pd.Timestamp(last).date().isoformat()
    prev = read_json("volume_surge.json") or {}
    hist = [x for x in prev.get("history", []) if x.get("date") != date and not prev.get("sample")]
    hist.append({"date": date, **counts})
    hist = sorted(hist, key=lambda x: x["date"])[-HIST_KEEP:]
    payload = {
        "date": date, "live": live or {"intraday": False}, "universe": n_all, "counts": counts,
        "median_rvol": _f(float(np.median(rvols)), 2) if rvols else None,
        "broad": share >= BROAD_SHARE, "share": _f(share * 100, 1),
        "rules": {"avg_n": AVG_N, "rvol_min": RVOL_MIN, "price_min": PRICE_MIN, "avgvol_min": AVGVOL_MIN},
        "rows": rows, "history": hist,
    }
    print(f"  {date}: 거래량 급증 {counts['all']} (상승 {counts['up']} · 하락 {counts['down']} · 보합 {counts['flat']})"
          f" · 종목군 중앙 배수 {payload['median_rvol']}")
    write_json("volume_surge.json", payload)
    return payload
