"""공통 유틸: 경로, 한국시간, JSON 입출력, 야후 시세 일괄 다운로드."""
from __future__ import annotations

import json
import math
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CONFIG = ROOT / "config"
DATA = ROOT / "site" / "data"
KST = timezone(timedelta(hours=9))


def now_kst() -> datetime:
    return datetime.now(KST)


def load_config(name: str) -> dict:
    return json.loads((CONFIG / name).read_text(encoding="utf-8"))


def clean(o):
    """NaN/inf → None, numpy 숫자 → 파이썬 숫자 (JSON 직렬화용)."""
    if isinstance(o, dict):
        return {str(k): clean(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [clean(v) for v in o]
    if hasattr(o, "item") and not isinstance(o, (str, bytes)):
        try:
            o = o.item()
        except Exception:
            pass
    if isinstance(o, float) and (math.isnan(o) or math.isinf(o)):
        return None
    return o


def write_json(name: str, payload: dict) -> None:
    DATA.mkdir(parents=True, exist_ok=True)
    payload = dict(payload)
    payload.setdefault("updated", now_kst().isoformat(timespec="minutes"))
    (DATA / name).write_text(
        json.dumps(clean(payload), ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )
    print(f"  → data/{name} 저장")


def read_json(name: str) -> dict | None:
    p = DATA / name
    if p.exists():
        try:
            return json.loads(p.read_text(encoding="utf-8"))
        except Exception:
            return None
    return None


def daily_index(df):
    """일봉 인덱스를 '날짜'로 통일하고 같은 날짜가 여러 줄이면 하나로 합침.
    장 마감 직후 야후가 당일 봉 시각을 종목마다 다르게(자정/마지막 체결 시각, 시간대 유무) 주면
    같은 날이 두 줄로 쪼개져 마지막 거래일을 놓치는 문제가 있었음."""
    import pandas as pd

    if df is None or df.empty:
        return df
    idx = pd.to_datetime(df.index)
    if idx.tz is not None:
        idx = idx.tz_localize(None)
    df = df.copy()
    df.index = idx.normalize()
    return df.groupby(level=0).last().sort_index()  # 날짜별로 비어 있지 않은 마지막 값


def download_closes(tickers: list[str], period: str = "14mo"):
    """여러 종목 일봉 종가를 한 번에 받아 DataFrame(열=티커)으로 반환."""
    import pandas as pd
    import yfinance as yf

    tickers = list(dict.fromkeys(tickers))
    frames = []
    for i in range(0, len(tickers), 60):
        chunk = tickers[i : i + 60]
        for attempt in range(3):
            try:
                df = yf.download(
                    chunk, period=period, interval="1d", auto_adjust=True,
                    progress=False, threads=True, group_by="column",
                )
                close = df["Close"] if isinstance(df.columns, pd.MultiIndex) else df[["Close"]].rename(columns={"Close": chunk[0]})
                frames.append(close)
                break
            except Exception as e:  # 일시적 차단 대비 재시도
                print(f"  ! 다운로드 재시도 {attempt + 1}: {e}")
                time.sleep(5 * (attempt + 1))
    if not frames:
        return pd.DataFrame()
    out = pd.concat(frames, axis=1)
    out = out.loc[:, ~out.columns.duplicated()]
    return daily_index(out)


def pct(a, b):
    try:
        if a is None or b is None or b == 0 or math.isnan(a) or math.isnan(b):
            return None
        return (a / b - 1) * 100
    except Exception:
        return None


def market_cap(ticker: str):
    """시가총액. ETF처럼 시가총액이 없으면 순자산(totalAssets)으로 대신합니다."""
    import yfinance as yf

    tk = yf.Ticker(ticker)
    try:
        fi = tk.fast_info
        mc = fi.get("marketCap") if hasattr(fi, "get") else fi.market_cap
        if mc:
            return float(mc)
    except Exception:
        pass
    try:
        info = tk.info or {}
        for k in ("marketCap", "totalAssets", "netAssets"):
            if info.get(k):
                return float(info[k])
    except Exception:
        pass
    return None

def us_session(grace_min: int = 20):
    """미국 정규장 상태. (장중 여부, 경과 비율 0~1, 뉴욕 현재 시각).
    grace_min: 마감 후 이 시간(분)까지는 '방금 마감'으로 보고 비율 1로 계산."""
    from zoneinfo import ZoneInfo

    ny = datetime.now(ZoneInfo("America/New_York"))
    if ny.weekday() >= 5:
        return False, 1.0, ny
    open_ = ny.replace(hour=9, minute=30, second=0, microsecond=0)
    mins = (ny - open_).total_seconds() / 60
    if mins < 0 or mins > 390 + grace_min:
        return False, 1.0, ny
    return mins <= 390, max(0.05, min(1.0, mins / 390)), ny
