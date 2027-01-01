/* 마켓 계측소 — 화면 렌더링. 데이터는 data/*.json(자동 갱신)과 content/*.json(직접 편집)에서 읽습니다. */
(() => {
  "use strict";
  // Cloudflare Worker 주소 (예: "https://market-station.아이디.workers.dev"). 비워 두면 '열 때 갱신'을 쓰지 않습니다.
  const WORKER_URL = "https://market-station.won292.workers.dev";
  const $ = (s, el = document) => el.querySelector(s);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  const DOW = ["일", "월", "화", "수", "목", "금", "토"];

  const fmt = (v, d = 2) => (v == null || isNaN(v) ? "—" : Number(v).toLocaleString("ko-KR", { minimumFractionDigits: d, maximumFractionDigits: d }));
  const sgn = (v, d = 2) => (v == null || isNaN(v) ? "—" : (v > 0 ? "+" : "") + fmt(v, d) + "%");
  const cls = (v) => (v == null || Math.abs(v) < 0.005 ? "flat" : v > 0 ? "up" : "down");
  const price = (v) => (v == null ? "—" : Math.abs(v) >= 1000 ? fmt(v, 0) : Math.abs(v) >= 10 ? fmt(v, 2) : fmt(v, 3));

  const STORE = {
    get(k, d) { try { return JSON.parse(localStorage.getItem("mv:" + k)) ?? d; } catch { return d; } },
    set(k, v) { try { localStorage.setItem("mv:" + k, JSON.stringify(v)); } catch {} },
  };

  async function load(path) {
    const pre = window.__DATA__ && window.__DATA__[path];
    if (pre) return pre;
    try {
      const r = await fetch(path + "?v=" + Math.floor(Date.now() / 60000), { cache: "no-store" });
      if (!r.ok) throw new Error(r.status);
      return await r.json();
    } catch (e) { console.warn("불러오기 실패", path, e); return null; }
  }

  function hex(c) { const m = c.replace("#", ""); const n = parseInt(m.length === 3 ? m.split("").map((x) => x + x).join("") : m, 16); return [n >> 16 & 255, n >> 8 & 255, n & 255]; }
  function mix(a, b, t) { const A = hex(a), B = hex(b); return `rgb(${A.map((x, i) => Math.round(x + (B[i] - x) * t)).join(",")})`; }
  function lum(c) { const m = c.match(/\d+/g).map(Number); return (0.299 * m[0] + 0.587 * m[1] + 0.114 * m[2]) / 255; }

  function seg(el, options, value, onChange) {
    el.innerHTML = options.map(([v, l]) => `<button type="button" data-v="${esc(v)}" aria-pressed="${v === value}">${esc(l)}</button>`).join("");
    el.onclick = (e) => {
      const b = e.target.closest("button"); if (!b) return;
      el.querySelectorAll("button").forEach((x) => x.setAttribute("aria-pressed", x === b));
      onChange(b.dataset.v);
    };
  }
  function spark(vals, w = 64, h = 30) {
    if (!vals || vals.length < 2) return "";
    const mn = Math.min(...vals), mx = Math.max(...vals), r = mx - mn || 1;
    const pts = vals.map((v, i) => [(i / (vals.length - 1)) * (w - 4) + 2, h - 3 - ((v - mn) / r) * (h - 6)]);
    const c = vals[vals.length - 1] >= vals[0] ? "var(--up)" : "var(--down)";
    const last = pts[pts.length - 1];
    return `<svg viewBox="0 0 ${w} ${h}" aria-hidden="true"><path d="M${pts.map((p) => p.map((x) => x.toFixed(1)).join(",")).join("L")}L${w - 2},${h}L2,${h}Z" fill="${c}" opacity=".12"/><polyline points="${pts.map((p) => p.join(",")).join(" ")}" fill="none" stroke="${c}" stroke-width="1.5"/><circle cx="${last[0]}" cy="${last[1]}" r="2.2" fill="${c}"/></svg>`;
  }
  const tip = document.createElement("div"); tip.className = "tip"; tip.hidden = true; document.body.appendChild(tip);
  function showTip(html, e) { tip.innerHTML = html; tip.hidden = false; const x = Math.min(e.clientX + 14, innerWidth - tip.offsetWidth - 8); const y = e.clientY + 16 + tip.offsetHeight > innerHeight ? e.clientY - tip.offsetHeight - 10 : e.clientY + 16; tip.style.left = x + "px"; tip.style.top = y + "px"; }
  function hideTip() { tip.hidden = true; }

  // 종목 링크: 네이버페이 증권 (거래소 코드를 아직 모르면 네이버 검색)
  function nvLink(t) {
    const c = D.naver && D.naver.codes && D.naver.codes[t];
    return c ? `https://stock.naver.com/worldstock/stock/${encodeURIComponent(c)}/price`
             : `https://search.naver.com/search.naver?query=${encodeURIComponent(t + " 주가")}`;
  }
  const GROUP_VAR = { 주도: "--g-lead", 방어: "--g-def", 탐색: "--g-exp" };
  const D = {};
  const rerender = [];

  /* ── 상태 표시 ── */
  function stamp() {
    const st = D.status || {};
    const show = (iso) => (iso ? iso.slice(5, 16).replace("T", " ").replace("-", "/") : "—");
    $("#stamp").textContent = st.sample ? "샘플 데이터" : `미장 ${show(st.us)} · 국장 ${show(st.kr)} · BTC ${show(st.btc)}`;
    const sample = Object.values(D).some((x) => x && x.sample);
    $("#sample").hidden = !sample;
  }

  /* ── 나의 한마디 ── */
  function notes() {
    const n = (D.notes && D.notes.items) || [];
    $("#notes").innerHTML = n.length
      ? n.slice(0, 5).map((x) => `<article class="note"><div class="d">${esc(x.date)}</div><h3>${esc(x.title)}</h3><p>${esc(x.body)}</p>${x.link ? `<a href="${esc(x.link)}" target="_blank" rel="noopener">관련 링크 ↗</a>` : ""}</article>`).join("")
      : `<p class="empty">content/notes.json 에 메모를 적으면 여기에 표시됩니다.</p>`;
  }

  /* ── 체온계 ── */
  let thermoMkt = STORE.get("thermo", "us");
  function thermoSVG(t) {
    const v = t == null ? 0 : Math.max(0, Math.min(100, t));
    const top = 18, bot = 200, fillY = bot - (bot - top) * v / 100;
    const col = mix(css("--down"), css("--up"), v / 100);
    const ticks = [0, 20, 40, 60, 80, 100].map((k) => { const y = bot - (bot - top) * k / 100; return `<line x1="70" x2="78" y1="${y}" y2="${y}" stroke="var(--muted)"/><text x="82" y="${y + 4}" font-size="10" fill="var(--muted)" font-family="var(--f-num)">${k}</text>`; }).join("");
    return `<svg viewBox="0 0 120 250" role="img" aria-label="체온 ${fmt(t, 0)}도"><rect x="44" y="${top - 8}" width="22" height="${bot - top + 30}" rx="11" fill="var(--soft)" stroke="var(--line)"/><rect x="50" y="${fillY}" width="10" height="${bot - fillY + 12}" fill="${col}"/><circle cx="55" cy="${bot + 26}" r="20" fill="${col}" stroke="var(--line)"/>${ticks}</svg>`;
  }
  function thermo() {
    const T = D.thermo; const box = $("#thermo-body");
    if (!T) { box.innerHTML = `<p class="empty">체온계 데이터를 아직 받지 못했습니다.</p>`; return; }
    const b = T[thermoMkt];
    if (!b) { box.innerHTML = `<p class="empty">이 시장 데이터가 아직 없습니다.</p>`; return; }
    const gauges = b.parts.map((p) => `<div class="gauge"><div class="row1"><span>${esc(p.label)}</span><b class="num">${p.value == null ? "—" : fmt(p.value, p.unit === "%" ? 1 : 1) + p.unit}</b></div><div class="track"><span class="mk" style="left:${p.score ?? 50}%"></span></div><small>${esc(p.note)} · 점수 ${p.score == null ? "—" : fmt(p.score, 0)}</small></div>`).join("");
    const idx = b.indices.map((i) => `<div class="idx"><span class="n">${esc(i.name)}</span><span class="v">${price(i.last)}</span><span class="c ${cls(i.chg1d)}">${sgn(i.chg1d)} <span class="flat">1주 ${sgn(i.chg1w, 1)}</span></span>${spark(i.spark)}</div>`).join("");
    box.innerHTML = `<div class="thermo"><div class="thermo-fig">${thermoSVG(b.temp)}<div><div class="t num">${fmt(b.temp, 0)}°</div><div class="l">${esc(b.label)}</div><div class="l num">기준일 ${esc(b.asof)}</div></div></div>
      <div class="gauges">${gauges}</div><div class="idx-col"><h3 class="sub">주요 지표</h3><div class="idx-grid">${idx}</div></div></div>
      <div class="hist"><h3>체온 추이 (최근 3개월 + 이번 달)</h3>${histSVG(T.history || [])}<div class="legend"><span><i style="background:var(--accent)"></i>미국</span><span><i style="background:var(--g-lead)"></i>한국</span><span>20 이하 공포 · 80 이상 과열</span></div></div>`;
  }
  function histSVG(h) {
    if (h.length < 2) return `<p class="empty">추이는 갱신이 쌓이면 그려집니다.</p>`;
    // 실제 표시 폭에 맞춰 그려서 글씨·선이 늘어나지 않게 함 (섹션 폭 전체)
    const host = $("#thermo-body");
    const W = Math.max(280, Math.round(((host && host.clientWidth) || 800) * 1));
    const H = 360, L = 44, R = 44, T = 14, B = 26;  // 좌우 여백 동일
    // 가로축 = 3달 전 1일 ~ 오늘 (한국시간), 5일 간격 눈금
    const DAY = 864e5, KST = 9 * 3600e3, t1 = Date.now();
    const nowK = new Date(t1 + KST);
    const kDate = (y, mo, d) => Date.UTC(y, mo, d) - KST;  // 한국시간 그날 0시
    const t0 = kDate(nowK.getUTCFullYear(), nowK.getUTCMonth() - 3, 1);
    h = h.map((r) => ({ ...r, _t: Date.parse(r.at) })).filter((r) => r._t >= t0 && !isNaN(r._t));
    const n = h.length;
    if (n < 2) return `<p class="empty">추이는 갱신이 쌓이면 그려집니다.</p>`;
    // 매달을 1~10일 · 10~20일 · 20일~다음 달 1일 세 칸으로 같은 너비로 나눔 (달 길이와 상관없이)
    const m0y = nowK.getUTCFullYear(), m0m = nowK.getUTCMonth() - 3;
    const slot = (t) => {
      const d = new Date(t + KST), yy = d.getUTCFullYear(), mo = d.getUTCMonth();
      const b = [kDate(yy, mo, 1), kDate(yy, mo, 10), kDate(yy, mo, 20), kDate(yy, mo + 1, 1)];
      const seg = t < b[1] ? 0 : t < b[2] ? 1 : 2;
      const months = (yy - m0y) * 12 + (mo - m0m);
      return months * 3 + seg + (t - b[seg]) / (b[seg + 1] - b[seg]);
    };
    const span = slot(t1);
    const xt = (t) => L + (slot(t) / span) * (W - L - R);
    const x = (i) => xt(h[i]._t);
    const y = (v) => T + (1 - v / 100) * (H - T - B);
    const pts = (k) => h.map((r, i) => (r[k] == null ? null : [x(i), y(r[k])])).filter(Boolean);
    const path = (p) => (window.d3 ? d3.line().curve(d3.curveMonotoneX)(p) : "M" + p.map((q) => q.map((v) => v.toFixed(1)).join(",")).join("L"));
    const uid = "th" + Math.random().toString(36).slice(2, 7);
    const series = [["us", "var(--accent)", "미국"], ["kr", "var(--g-lead)", "한국"]];
    let defs = "", body = "";
    // 공포·과열 구간 옅은 띠
    body += `<rect x="${L}" y="${y(100)}" width="${W - L - R}" height="${y(80) - y(100)}" fill="var(--up)" opacity=".06"/>`;
    body += `<rect x="${L}" y="${y(20)}" width="${W - L - R}" height="${y(0) - y(20)}" fill="var(--down)" opacity=".06"/>`;
    body += `<text x="${L + 6}" y="${y(100) + 12}" font-size="10" fill="var(--up)" opacity=".8">과열</text><text x="${L + 6}" y="${y(0) - 6}" font-size="10" fill="var(--down)" opacity=".8">공포</text>`;
    [0, 20, 40, 60, 80, 100].forEach((v) => {
      body += `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" stroke="var(--line)" stroke-width="1" ${v === 20 || v === 80 ? 'stroke-dasharray="2 4"' : ""} opacity="${v % 100 ? 0.7 : 1}" shape-rendering="crispEdges"/>`;
      body += `<text x="${L - 8}" y="${y(v) + 3.5}" text-anchor="end" font-size="10" fill="var(--muted)" font-family="var(--f-num)">${v}</text>`;
    });
    series.forEach(([k, c], si) => {
      const p = pts(k); if (p.length < 2) return;
      const d = path(p);
      defs += `<linearGradient id="${uid}${si}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${c}" stop-opacity=".16"/><stop offset="1" stop-color="${c}" stop-opacity="0"/></linearGradient>`;
      body += `<path d="${d}L${p[p.length - 1][0]},${y(0)}L${p[0][0]},${y(0)}Z" fill="url(#${uid}${si})"/>`;
      body += `<path d="${d}" fill="none" stroke="${c}" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"/>`;
      const e = p[p.length - 1], lastRow = [...h].reverse().find((r) => r[k] != null), val = lastRow ? lastRow[k] : null;
      body += `<circle cx="${e[0]}" cy="${e[1]}" r="3.5" fill="${c}" stroke="var(--panel)" stroke-width="2"/>`;
      body += `<text x="${e[0] + 8}" y="${e[1] + 4}" font-size="11" font-weight="600" fill="${c}" font-family="var(--f-num)">${val == null ? "" : Math.round(val) + "°"}</text>`;
    });
    // 매달 1일(굵게·월 이름), 10·20일(숫자), 5·15·25일(옅은 선) — 30·31일은 다음 달 1일과 겹쳐 생략 + 오른쪽 끝 '오늘'
    let ticks = "";
    // 눈금 종류: month(1일·굵게·"11월"), mid(10·20일·얇게·숫자), faint(5·15·25일·아주 옅게·숫자 없음)
    const tickAt = (t, label, kind) => {
      const xx = xt(t);
      const st = kind === "month" ? ["var(--muted)", 1.5, 0.55] : kind === "mid" ? ["var(--line)", 1, 0.9] : ["var(--line)", 1, 0.45];
      ticks += `<line x1="${xx}" x2="${xx}" y1="${y(100)}" y2="${y(0) + (kind === "faint" ? 0 : 4)}" stroke="${st[0]}" stroke-width="${st[1]}" opacity="${st[2]}" ${kind === "faint" ? 'stroke-dasharray="2 3"' : ""}/>`;
      if (label) ticks += `<text x="${xx}" y="${H - 7}" text-anchor="middle" font-size="${kind === "month" ? 11 : 10}" fill="var(${kind === "month" ? "--ink" : "--muted"})" font-family="var(--f-num)" ${kind === "month" ? 'font-weight="600"' : ""}>${label}</text>`;
    };
    const xEnd = xt(t1);
    for (let k = 0; k <= 3; k++) {
      const yy = nowK.getUTCFullYear(), mo = nowK.getUTCMonth() - 3 + k;
      for (const d of [1, 5, 10, 15, 20, 25]) {
        const t = kDate(yy, mo, d);
        if (t > t1) continue;
        const dt = new Date(t + KST);
        const kind = d === 1 ? "month" : d % 10 === 0 ? "mid" : "faint";
        const nearEnd = xEnd - xt(t) < 34;  // '오늘' 글자와 겹치면 숫자 생략
        const label = nearEnd || kind === "faint" ? "" : kind === "month" ? `${dt.getUTCMonth() + 1}월` : String(d);
        tickAt(t, label, kind);
      }
    }
    tickAt(t1, "", "mid");
    ticks += `<text x="${xEnd}" y="${H - 7}" text-anchor="end" font-size="10" fill="var(--muted)" font-family="var(--f-num)">오늘</text>`;
    body = ticks + body;
    return `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="체온 추이"><defs>${defs}</defs>${body}</svg>`;
  }


  /* ── 히트맵 (파인비즈식: 섹터 > 업종 > 종목, 크기 = 시가총액) ── */
  let hmMkt = STORE.get("hmMkt", "sp500"), hmPer = STORE.get("hmPer", "d1"), hmCol = STORE.get("hmCol", "us");
  const FV = { neg: ["#f63538", "#bf4045", "#8b444e"], flat: "#414554", pos: ["#35764e", "#2f9e4f", "#30cc5a"] };
  const PER_MAX = { d1: 3, w1: 6, m1: 10 };  // 색이 가장 진해지는 등락률
  const INDEX_TABS = new Set(["sp500", "dow", "ndx"]);
  function heatColor(v) {
    if (v == null || isNaN(v)) return FV.flat;
    const up = hmCol === "kr" ? FV.neg : FV.pos, dn = hmCol === "kr" ? FV.pos : FV.neg;
    const stops = [dn[0], dn[1], dn[2], FV.flat, up[0], up[1], up[2]];  // -3 … +3 단계
    const x = Math.max(-3, Math.min(3, (v / PER_MAX[hmPer]) * 3)) + 3;
    const k = Math.min(5, Math.floor(x));
    return mix(stops[k], stops[k + 1], x - k);
  }
  function heatLegend() {
    const m = PER_MAX[hmPer], steps = [-3, -2, -1, 0, 1, 2, 3];
    $("#hm-legend").innerHTML = steps.map((k) => { const v = (k / 3) * m; return `<span class="fv-step" style="background:${heatColor(v)}">${k > 0 ? "+" : ""}${+(v).toFixed(m % 3 ? 1 : 0)}%</span>`; }).join("");
  }
  function heatmap() {
    const box = $("#tm"); const H = D.heat;
    const tiles = H && H[hmMkt];
    heatLegend();
    box.classList.toggle("idx", INDEX_TABS.has(hmMkt));
    if (!tiles || !tiles.length || !window.d3) { box.innerHTML = `<p class="empty" style="padding:16px;color:#c9ccd3">이 탭의 데이터를 아직 받지 못했습니다. 다음 갱신 후 표시됩니다.</p>`; return; }
    const W = box.clientWidth, Hh = box.clientHeight;
    const nested = tiles.some((t) => t.ind);
    const sec = {};
    tiles.forEach((t, i) => { const s = (sec[t.sector] ||= {}); (s[nested ? (t.ind || t.sector) : "_"] ||= []).push({ ...t, _i: i }); });
    const data = { children: Object.entries(sec).map(([name, inds]) => ({ name, children: nested
      ? Object.entries(inds).map(([iname, ch]) => ({ name: iname, children: ch }))
      : inds._ })) };
    const lin = INDEX_TABS.has(hmMkt);
    const root = d3.hierarchy(data).sum((d) => (d.cap ? (lin ? d.cap : d.cap ** 0.8) : 0)).sort((a, b) => b.value - a.value);
    d3.treemap().size([W, Hh]).round(true).tile(d3.treemapSquarify.ratio(1))
      .paddingOuter((d) => (d.depth === 0 ? 0 : 1)).paddingInner((d) => (d.depth === 0 ? 3 : 1))
      .paddingTop((d) => (d.depth === 1 ? 17 : d.depth === 2 && nested ? 11 : d.depth === 0 ? 0 : 1))(root);
    let html = "";
    root.children.forEach((s) => {
      const sw = s.x1 - s.x0;
      html += `<div class="fv-sec" style="left:${s.x0}px;top:${s.y0}px;width:${sw}px;height:${s.y1 - s.y0}px"><span>${sw > 40 ? esc(s.data.name) : ""}</span></div>`;
      (nested ? s.children : [s]).forEach((g) => {
        if (nested) { const gw = g.x1 - g.x0; if (gw > 46 && g.y1 - g.y0 > 30) html += `<div class="fv-ind" style="left:${g.x0}px;top:${g.y0}px;width:${gw}px">${esc(g.data.name)}</div>`; }
        (g.children || []).forEach((n) => {
          const t = n.data, w = n.x1 - n.x0, h = n.y1 - n.y0, v = t[hmPer], bg = heatColor(v);
          const code = INDEX_TABS.has(hmMkt) || hmMkt === "etf" ? t.t : t.name;
          // 글씨 크기 = 타일 면적에 비례 (큰 종목일수록 크게), 단 타일 폭·높이를 넘지 않게
          const fs = Math.max(9, Math.min(60, Math.sqrt(w * h) / 4.5, w / (Math.max(3, code.length) * 0.62), h / 2.2));
          const showCode = w >= 18 && h >= 12;
          const showPct = showCode && h >= fs * 2.2 && w >= 30;
          const label = showCode ? `<b${fs < 13 ? ' class="sm"' : ""} style="font-size:${fs.toFixed(1)}px">${esc(code)}</b>${showPct ? `<span style="font-size:${Math.max(9, fs * 0.6).toFixed(1)}px">${sgn(v, 2)}</span>` : ""}` : "";
          const g2 = t.group ? ` g" style="--gc:var(${GROUP_VAR[t.group]});` : `" style="`;
          html += `<div class="tile${g2}left:${n.x0}px;top:${n.y0}px;width:${w}px;height:${h}px;background:${bg}" data-i="${t._i}">${label}</div>`;
        });
      });
    });
    box.innerHTML = html;
    box.onmousemove = (e) => {
      const el = e.target.closest(".tile"); if (!el) return hideTip();
      const t = tiles[+el.dataset.i]; if (!t) return;
      const peers = tiles.filter((x) => x.sector === t.sector && (x.ind || "") === (t.ind || "")).sort((a, b) => b.cap - a.cap).slice(0, 8);
      const rows = peers.map((x) => `<tr${x.t === t.t ? ' class="me"' : ""}><td>${esc(INDEX_TABS.has(hmMkt) ? x.t : x.name)}</td><td class="num">${price(x.last)}</td><td class="num" style="color:${heatColor(x[hmPer])}">${sgn(x[hmPer], 2)}</td></tr>`).join("");
      showTip(`<b>${esc(t.name)}</b> <span class="num">${esc(t.t)}${t.alt ? " · " + esc(t.alt) + " 포함" : ""}</span><br><span style="opacity:.75">${esc(t.sector)}${t.ind && t.ind !== t.sector ? " · " + esc(t.ind) : ""}${t.group ? " · " + esc(t.group) : ""}</span><br><span class="num">${price(t.last)} · 1일 ${sgn(t.d1)} · 1주 ${sgn(t.w1)} · 1개월 ${sgn(t.m1)}</span>${peers.length > 1 ? `<table class="tip-peers">${rows}</table>` : ""}`, e);
    };
    box.onmouseleave = hideTip;
  }

  /* ── 캘린더 ── */
  let calFilter = STORE.get("calF", "all"), calView = STORE.get("calV", "cal");
  const CAT = {
    macro: ["거시·지표", "var(--muted)"], fomc: ["FOMC", "var(--fomc)"], holiday: ["휴장·시장 이벤트", "var(--line)"],
    주도: ["주도", "var(--g-lead)"], 방어: ["방어", "var(--g-def)"], 탐색: ["탐색", "var(--g-exp)"],
  };
  const lv = (n) => (n >= 3 ? "◆◆◆" : n === 2 ? "◆◆" : n === 1 ? "◆" : "");
  function calPass(e) {
    if (calFilter === "all") return true;
    if (calFilter === "macro") return ["macro", "fomc", "holiday"].includes(e.cat);
    return e.cat === calFilter;
  }
  function evHTML(e) {
    const vals = [e.actual ? `발표 <b>${esc(e.actual)}</b>` : "", e.forecast ? `예상 ${esc(e.forecast)}` : "", e.previous ? `이전 ${esc(e.previous)}` : ""].filter(Boolean).join(" ");
    return `<div class="ev ${e.cat === "fomc" ? "fomc" : ""}" style="--cc:${CAT[e.cat]?.[1] || "var(--line)"}"><div class="tt"><span>${esc(e.time || "종일")}</span><span>${esc(e.flag || "")}</span><span class="lv">${lv(e.level)}</span></div><div class="ti">${e.estimated ? "★ " : ""}${esc(e.title)}</div>${vals ? `<div class="vals">${vals}</div>` : ""}</div>`;
  }
  function calendar() {
    const C = D.cal; const box = $("#cal-body");
    if (!C) { box.innerHTML = `<p class="empty">일정 데이터를 아직 받지 못했습니다.</p>`; return; }
    const evs = C.events.filter(calPass);
    const today = C.start;
    const days = Array.from({ length: 7 }, (_, k) => { const d = new Date(today + "T00:00:00+09:00"); d.setDate(d.getDate() + k); return d; });
    const iso = (d) => new Date(d.getTime() + 9 * 3600e3).toISOString().slice(0, 10);
    let main;
    if (calView === "cal") {
      main = `<div class="week">${days.map((d) => { const k = iso(d); const list = evs.filter((e) => e.date === k); const dw = new Date(k + "T12:00:00+09:00").getUTCDay();
        return `<div class="day ${k === today ? "today" : ""}"><h4><span>${k === today ? "오늘" : DOW[dw] + "요일"}</span><span class="num">${k.slice(5).replace("-", "/")}</span></h4>${list.map(evHTML).join("") || `<span class="flat" style="font-size:12px">일정 없음</span>`}</div>`; }).join("")}</div>`;
    } else {
      main = evs.length ? `<div class="list"><div class="list-scroll"><table><thead><tr><th>날짜·시간</th><th>일정</th><th>분류</th><th>발표 / 예상 / 이전</th></tr></thead><tbody>${evs.map((e) => `<tr><td class="num">${e.date.slice(5).replace("-", "/")} ${esc(e.time || "종일")}</td><td><span class="dot" style="--cc:${CAT[e.cat]?.[1]}"></span>${esc(e.flag || "")} ${e.estimated ? "★ " : ""}${esc(e.title)} <span style="color:var(--accent);font-size:10px">${lv(e.level)}</span></td><td>${esc(CAT[e.cat]?.[0] || e.cat)}</td><td class="num">${esc(e.actual || "—")} / ${esc(e.forecast || "—")} / ${esc(e.previous || "—")}</td></tr>`).join("")}</tbody></table></div></div>` : `<p class="empty">이 분류의 일정이 없습니다.</p>`;
    }
    const dx = C.diagnosis;
    const rx = dx ? `<aside class="rx"><div class="no">CHART NO. ${esc(dx.chart_no)}</div><h3>오늘의 진단서</h3><ul>${dx.lines.map((l) => `<li>${esc(l)}</li>`).join("")}</ul><div class="verdict">처방: ${esc(dx.verdict)}</div><div class="sig">계측소 자동 진단 · ${esc(dx.date)}</div></aside>` : "";
    box.innerHTML = `<div class="cal-wrap"><div style="min-width:0">${main}</div>${rx}</div>`;
  }

  /* ── BTC 청산맵 ── */
  let btcWin = STORE.get("btcW", "3d"), livePrice = null;
  function btc() {
    const B = D.btc; const cv = $("#btc-cv"); const side = $("#btc-side");
    const w = B && B.windows && B.windows[btcWin];
    if (!w) { side.innerHTML = `<p class="empty">청산맵 데이터를 아직 받지 못했습니다.</p>`; cv.hidden = true; return; }
    cv.hidden = false;
    const dpr = devicePixelRatio || 1, W = cv.clientWidth, H = cv.clientHeight;
    cv.width = W * dpr; cv.height = H * dpr;
    const g = cv.getContext("2d"); g.scale(dpr, dpr);
    const L = 58, R = 74, T = 8, Bm = 22, pw = W - L - R, ph = H - T - Bm;
    const n = w.times.length, nb = w.edges.length - 1, lo = w.edges[0], hi = w.edges[nb];
    const yP = (p) => T + ph - ((p - lo) / (hi - lo)) * ph;
    g.fillStyle = css("--heat0"); g.fillRect(L, T, pw, ph);
    const stops = ["--heat0", "--heat1", "--heat2", "--heat3"].map(css);
    const ramp = (v) => { const t = Math.sqrt(v / 1000) * 3; const k = Math.min(2, Math.floor(t)); return mix(stops[k], stops[k + 1], Math.min(1, t - k)); };
    const cw = pw / n, ch = ph / nb;
    for (let i = 0; i < n; i++) for (let b = 0; b < nb; b++) { const v = w.heat[i][b]; if (v < 8) continue; g.fillStyle = ramp(v); g.fillRect(L + i * cw, T + ph - (b + 1) * ch, Math.ceil(cw) + 0.5, Math.ceil(ch) + 0.5); }
    // 고저 범위 + 종가선
    g.strokeStyle = css("--ink"); g.lineWidth = 1.6; g.beginPath();
    w.price.forEach((p, i) => { const x = L + (i + 0.5) * cw, y = yP(p); i ? g.lineTo(x, y) : g.moveTo(x, y); }); g.stroke();
    // 현재가
    const cur = livePrice || w.last; const yc = yP(cur);
    g.setLineDash([4, 4]); g.strokeStyle = css("--accent"); g.beginPath(); g.moveTo(L, yc); g.lineTo(L + pw, yc); g.stroke(); g.setLineDash([]);
    // 오른쪽: 남은 청산 물량 프로필
    const mxp = Math.max(...w.long_now, ...w.short_now, 1);
    for (let b = 0; b < nb; b++) {
      const y = T + ph - (b + 1) * ch;
      if (w.long_now[b]) { g.fillStyle = css("--down"); g.fillRect(L + pw + 4, y, (w.long_now[b] / mxp) * (R - 8), Math.max(1, ch - 0.5)); }
      if (w.short_now[b]) { g.fillStyle = css("--up"); g.fillRect(L + pw + 4, y, (w.short_now[b] / mxp) * (R - 8), Math.max(1, ch - 0.5)); }
    }
    // 축
    g.fillStyle = css("--muted"); g.font = `11px ${css("--f-num")}`; g.textAlign = "right";
    for (let k = 0; k <= 6; k++) { const p = lo + (hi - lo) * k / 6; g.fillText(fmt(p, 0), L - 6, yP(p) + 4); }
    g.textAlign = "center";
    const fmtT = (s) => { const d = new Date(s * 1000 + 9 * 3600e3); return btcWin === "24h" ? d.toISOString().slice(11, 16) : d.toISOString().slice(5, 10).replace("-", "/") + " " + d.toISOString().slice(11, 13) + "시"; };
    [0, Math.floor(n / 2), n - 1].forEach((i) => g.fillText(fmtT(w.times[i]), Math.min(Math.max(L + (i + 0.5) * cw, L + 40), L + pw - 40), H - 6));
    g.fillStyle = css("--accent"); g.textAlign = "left"; g.fillText(fmt(cur, 0), L + 4, yc - 5);
    // 툴팁
    cv.onmousemove = (e) => {
      const r = cv.getBoundingClientRect(); const x = e.clientX - r.left, y = e.clientY - r.top;
      if (x < L || x > L + pw || y < T || y > T + ph) return hideTip();
      const i = Math.min(n - 1, Math.floor((x - L) / cw)), b = Math.min(nb - 1, Math.floor((T + ph - y) / ch));
      showTip(`<span class="num">${fmtT(w.times[i])}</span><br>가격대 <span class="num">${fmt(w.edges[b], 0)}~${fmt(w.edges[b + 1], 0)}</span><br>밀집도 <span class="num">${(w.heat[i][b] / 10).toFixed(0)}%</span> · 종가 <span class="num">${fmt(w.price[i], 0)}</span>`, e);
    };
    cv.onmouseleave = hideTip;
    const m = w.magnet || {};
    const dist = (z) => (z ? sgn((z / cur - 1) * 100, 1) : "—");
    const rel = Object.entries(B.related || {}).map(([t, q]) => `<span class="chip"><b>${esc(t)}</b><span class="num ${cls(q.d1)}">${sgn(q.d1, 1)}</span></span>`).join("");
    side.innerHTML = `<div class="kv"><span class="k">BTC ${livePrice ? "실시간" : "기준"} 가격</span><span class="v">$${fmt(cur, 0)}</span></div>
      <div class="kv"><span class="k">위쪽 숏 청산 밀집</span><span class="v up">$${fmt(m.short_zone, 0)} <small class="num">${dist(m.short_zone)}</small></span></div>
      <div class="kv"><span class="k">아래쪽 롱 청산 밀집</span><span class="v down">$${fmt(m.long_zone, 0)} <small class="num">${dist(m.long_zone)}</small></span></div>
      <div class="legend"><span>적음</span><span class="ramp"></span><span>청산 밀집</span></div>
      <div class="legend"><span><i style="background:var(--up)"></i>숏 청산 잔량</span><span><i style="background:var(--down)"></i>롱 청산 잔량</span></div>
      <div><h3 class="sub">관련주</h3><div class="chips">${rel || '<span class="flat">—</span>'}</div></div>`;
  }
  async function pollBTC() {
    try {
      const r = await fetch("https://api.coinbase.com/v2/prices/BTC-USD/spot", { cache: "no-store" });
      const j = await r.json(); const p = parseFloat(j.data.amount);
      if (p > 0) { livePrice = p; btc(); }
    } catch {}
  }

  /* ── 실적 반응 ── */
  let coSel = STORE.get("co", null);
  function earnings() {
    const E = D.earn; const box = $("#earn-body"); const chips = $("#co-chips");
    const cs = (E && E.companies) || [];
    if (!cs.length) { chips.innerHTML = ""; box.innerHTML = `<p class="empty">실적 이력 데이터를 아직 받지 못했습니다.</p>`; return; }
    if (!cs.find((c) => c.t === coSel)) coSel = cs[0].t;
    chips.innerHTML = cs.map((c) => `<button type="button" aria-pressed="${c.t === coSel}" data-t="${esc(c.t)}" style="--gc:var(${GROUP_VAR[c.group]})">${esc(c.name)}</button>`).join("");
    chips.onclick = (e) => { const b = e.target.closest("button"); if (!b) return; coSel = b.dataset.t; STORE.set("co", coSel); earnings(); };
    const c = cs.find((x) => x.t === coSel); const rows = c.rows;
    const W = 640, H = 260, P = 40, B = 34, n = rows.length;
    const mx = Math.max(4, ...rows.flatMap((r) => [Math.abs(r.d1), Math.abs(r.d5)])) * 1.1;
    const y = (v) => P - 20 + (H - P - B + 20) / 2 - (v / mx) * ((H - P - B + 20) / 2) + 0;
    const bw = (W - P - 10) / n;
    let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(c.name)} 실적 발표 후 주가 반응">`;
    [-mx, -mx / 2, 0, mx / 2, mx].forEach((v) => { svg += `<line x1="${P}" x2="${W - 6}" y1="${y(v)}" y2="${y(v)}" stroke="var(--line)" ${v ? 'stroke-dasharray="2 4"' : ""}/><text x="${P - 6}" y="${y(v) + 3}" text-anchor="end" font-size="10" fill="var(--muted)" font-family="var(--f-num)">${v > 0 ? "+" : ""}${v.toFixed(0)}%</text>`; });
    rows.forEach((r, i) => {
      const x = P + i * bw + bw * 0.18, w1 = bw * 0.3;
      const bar = (v, xx, op) => `<rect x="${xx}" y="${Math.min(y(0), y(v))}" width="${w1}" height="${Math.max(1, Math.abs(y(v) - y(0)))}" fill="var(${v >= 0 ? "--up" : "--down"})" opacity="${op}"><title>${v.toFixed(1)}%</title></rect>`;
      svg += bar(r.d1, x, 1) + bar(r.d5, x + w1 + 2, 0.45);
      svg += `<text x="${x + w1}" y="${H - B + 14}" text-anchor="middle" font-size="10" fill="var(--muted)" font-family="var(--f-num)">${r.date.slice(2, 7).replace("-", ".")}</text>`;
      if (r.surprise != null) svg += `<text x="${x + w1}" y="${H - B + 27}" text-anchor="middle" font-size="10" fill="var(${r.surprise >= 0 ? "--up" : "--down"})" font-family="var(--f-num)">${r.surprise >= 0 ? "+" : ""}${r.surprise.toFixed(0)}%</text>`;
    });
    svg += `<text x="${P - 6}" y="${H - B + 27}" text-anchor="end" font-size="10" fill="var(--muted)">서프</text></svg>`;
    const last = rows[rows.length - 1];
    box.innerHTML = `<div class="earn"><div style="min-width:0">${svg}<div class="legend"><span><i style="background:var(--up)"></i>발표 후 1일</span><span><i style="background:var(--up);opacity:.45"></i>5일</span><span>아래 숫자: EPS 서프라이즈</span></div>
      <div class="earn-tbl"><table><thead><tr><th>발표일</th><th>시점</th><th>EPS 예상</th><th>EPS 실제</th><th>서프라이즈</th><th>1일 반응</th><th>5일 반응</th></tr></thead><tbody>${rows.slice().reverse().map((r) => `<tr><td class="num">${esc(r.date)}</td><td>${esc(r.when)}</td><td class="num">${fmt(r.eps_est)}</td><td class="num">${fmt(r.eps_act)}</td><td class="num ${cls(r.surprise)}">${sgn(r.surprise, 1)}</td><td class="num ${cls(r.d1)}">${sgn(r.d1, 1)}</td><td class="num ${cls(r.d5)}">${sgn(r.d5, 1)}</td></tr>`).join("")}</tbody></table></div></div>
      <div class="side" style="display:grid;gap:12px;align-content:start">
        <div class="kv"><span class="k">그룹</span><span class="v" style="color:var(${GROUP_VAR[c.group]})">${esc(c.group)}</span></div>
        <div class="kv"><span class="k">평균 1일 변동폭 (절대값)</span><span class="v">${fmt(c.avg_abs_d1, 1)}%</span></div>
        <div class="kv"><span class="k">발표 다음날 상승 비율</span><span class="v">${fmt(c.up_ratio, 0)}%</span></div>
        <div class="kv"><span class="k">직전 분기 반응</span><span class="v ${cls(last.d1)}">${sgn(last.d1, 1)}</span></div>
      </div></div>`;
  }

  /* ── 신고가·신저가 ── */
  const liveTag = (X) => {
    const L = X && X.live; if (!L) return "";
    const t = L.asof ? L.asof.slice(11, 16) : "";
    return L.intraday ? `<span class="live-b">장중 잠정 · ${esc(t)} KST · 장 진행 ${L.progress}%</span>` : `<span class="live-b done">마감 확정${t ? " · " + esc(t) + " KST 갱신" : ""}</span>`;
  };
  let hlKind = STORE.get("hlKind", "h52"), hlIdx = STORE.get("hlIdx", "all");
  const HL_LABEL = { h52: "52주 신고가", h30: "30주 신고가", l52: "52주 신저가", l30: "30주 신저가" };
  function highsLows() {
    const X = D.hl; const box = $("#hl-body"), sum = $("#hl-sum");
    if (!X || !X.lists) { sum.innerHTML = ""; box.innerHTML = `<p class="empty">신고가·신저가 데이터를 아직 받지 못했습니다. 다음 미국 장 마감 갱신 때 채워집니다.</p>`; return; }
    const hist = X.history || [];
    const net = hist.map((h) => h.h52 - h.l52);
    sum.innerHTML = `<div class="kv"><span class="k">기준일 (미국)</span><span class="v num">${esc(X.date)}</span>${liveTag(X)}</div>` +
      ["h52", "h30", "l52", "l30"].map((k) => `<div class="kv"><span class="k">${HL_LABEL[k]}</span><span class="v num ${k[0] === "h" ? "up" : "down"}">${X.counts[k]}</span></div>`).join("") +
      `<div class="kv"><span class="k">52주 순신고가 추이 (${hist.length}일)</span><span class="v">${net.length > 1 ? spark(net, 110, 30) : `<span class="num ${cls(net[0])}">${net[0] > 0 ? "+" : ""}${net[0] ?? "—"}</span>`}</span></div>`;
    const rows = (X.lists[hlKind] || []).filter((r) => hlIdx === "all" || r.idx.includes(hlIdx));
    if (!rows.length) { box.innerHTML = `<p class="empty">${esc(X.date)} ${HL_LABEL[hlKind]} 종목이 없습니다.</p>`; return; }
    const secs = {}; rows.forEach((r) => (secs[r.sector] = (secs[r.sector] || 0) + 1));
    const chips = Object.entries(secs).sort((a, b) => b[1] - a[1]).map(([k, v]) => `<span class="chip">${esc(k)} <b class="num">${v}</b></span>`).join("");
    const hi = hlKind[0] === "h";
    box.innerHTML = `<div class="chips" style="margin-bottom:10px">${chips}</div><div class="list list-scroll"><table><thead><tr><th>종목</th><th>섹터</th><th>지수</th><th>종가</th><th>등락</th><th>${hi ? "직전 고점" : "직전 저점"}</th><th>종가 vs ${hi ? "고점" : "저점"}</th><th>거래량 배수</th></tr></thead><tbody>${rows.map((r) => `<tr>
      <td><a href="${nvLink(r.t)}" target="_blank" rel="noopener" title="네이버페이 증권에서 차트 보기"><b class="num">${esc(r.t)}</b></a> <span class="flat">${esc(r.name)}</span>${r.also52 ? ` <span class="chip hl-b">52주</span>` : ""}</td>
      <td>${esc(r.sector)}</td><td class="flat">${esc(r.idx.join("·"))}</td>
      <td class="num">${price(r.close)}</td><td class="num ${cls(r.d1)}">${sgn(r.d1)}</td><td class="num">${price(r.ref)}</td>
      <td class="num ${cls(r.gap)}">${sgn(r.gap)}</td><td class="num">${r.vr == null ? "—" : fmt(r.vr, 1) + "배"}</td></tr>`).join("")}</tbody></table></div>
      <p class="cadence" style="margin-top:8px">종가 vs ${hi ? "고점" : "저점"}: 장중에 돌파했더라도 종가가 기준선 ${hi ? "아래" : "위"}로 돌아왔으면 ${hi ? "음수" : "양수"} — 종가 돌파 여부 확인용 · 거래량 배수 = 당일 거래량 ÷ 직전 50일 평균</p>`;
  }

  /* ── 거래량 급증 ── */
  let volKind = STORE.get("volKind", "all"), volIdx = STORE.get("volIdx", "all");
  const VOL_LABEL = { all: "전체", up: "상승 동반", down: "하락 동반", flat: "가격 보합" };
  function volumeSurge() {
    const X = D.vol; const box = $("#vol-body"), sum = $("#vol-sum"), note = $("#vol-note");
    if (!X || !X.rows) { sum.innerHTML = ""; note.innerHTML = ""; box.innerHTML = `<p class="empty">거래량 급증 데이터를 아직 받지 못했습니다. 다음 미국 장 마감 갱신 때 채워집니다.</p>`; return; }
    const hist = X.history || [];
    sum.innerHTML = `<div class="kv"><span class="k">기준일 (미국)</span><span class="v num">${esc(X.date)}</span>${liveTag(X)}</div>` +
      `<div class="kv"><span class="k">급증 종목</span><span class="v num">${X.counts.all}</span></div>` +
      `<div class="kv"><span class="k">상승 동반</span><span class="v num up">${X.counts.up}</span></div>` +
      `<div class="kv"><span class="k">하락 동반</span><span class="v num down">${X.counts.down}</span></div>` +
      `<div class="kv"><span class="k">종목군 중앙 배수</span><span class="v num">${X.median_rvol == null ? "—" : fmt(X.median_rvol, 2) + "배"}</span></div>` +
      `<div class="kv"><span class="k">급증 종목 수 추이 (${hist.length}일)</span><span class="v">${hist.length > 1 ? spark(hist.map((h) => h.all), 110, 30) : `<span class="num">${hist[0]?.all ?? "—"}</span>`}</span></div>`;
    note.innerHTML = X.broad ? `<p class="vol-warn">종목군의 ${fmt(X.share, 0)}%가 동시에 급증했습니다 — 지수 리밸런싱·옵션 만기처럼 시장 전체 요인일 가능성이 커서, 개별 종목 신호로 보기 어렵습니다.</p>` : "";
    const rows = X.rows.filter((r) => (volKind === "all" || r.kind === volKind) && (volIdx === "all" || r.idx.includes(volIdx)));
    if (!rows.length) { box.innerHTML = `<p class="empty">${esc(X.date)} 조건에 맞는 종목이 없습니다.</p>`; return; }
    const secs = {}; rows.forEach((r) => (secs[r.sector] = (secs[r.sector] || 0) + 1));
    const chips = Object.entries(secs).sort((a, b) => b[1] - a[1]).map(([k, v]) => `<span class="chip">${esc(k)} <b class="num">${v}</b></span>`).join("");
    const mx = Math.max(...rows.map((r) => r.rvol), 2);
    const vol = (n) => (n >= 1e6 ? fmt(n / 1e6, 1) + "M" : fmt(n / 1e3, 0) + "K");
    box.innerHTML = `<div class="chips" style="margin-bottom:10px">${chips}</div><div class="list list-scroll"><table><thead><tr><th>종목</th><th>섹터</th><th>지수</th><th>거래량 배수</th><th>거래량 / 평균</th><th>거래대금</th><th>종가</th><th>등락</th><th>5일</th><th>연속</th><th>52주 고점 대비</th></tr></thead><tbody>${rows.map((r) => `<tr>
      <td><a href="${nvLink(r.t)}" target="_blank" rel="noopener" title="네이버페이 증권에서 차트 보기"><b class="num">${esc(r.t)}</b></a> <span class="flat">${esc(r.name)}</span>${r.new52 ? ` <span class="chip hl-b">52주 신고가</span>` : ""}</td>
      <td>${esc(r.sector)}</td><td class="flat">${esc(r.idx.join("·"))}</td>
      <td class="num"><span class="vbar"><i class="${cls(r.d1)}" style="width:${(r.rvol / mx) * 100}%"></i></span><b>${fmt(r.rvol, 1)}배</b></td>
      <td class="num flat">${vol(r.vol)} / ${vol(r.avg)}</td><td class="num">$${fmt(r.dv, 0)}M</td>
      <td class="num">${price(r.close)}</td><td class="num ${cls(r.d1)}">${sgn(r.d1)}</td><td class="num ${cls(r.d5)}">${sgn(r.d5, 1)}</td>
      <td class="num">${r.streak > 1 ? r.streak + "일" : "1일"}</td><td class="num ${cls(r.off52)}">${sgn(r.off52, 1)}</td></tr>`).join("")}</tbody></table></div>
      <p class="cadence" style="margin-top:8px">거래량 배수 = 당일 거래량 ÷ 직전 20일 평균 · 막대 색 = 당일 등락 방향 · 연속 = 평균의 1.5배 이상이 이어진 날 수 · 종목을 누르면 야후 뉴스로 이동 — 급증 원인(실적·공시·지수 편입)부터 확인하세요</p>`;
  }

  /* ── 인물의 한마디 ── */
  let who = "all";
  function voices() {
    const V = (D.voices && D.voices.items) || [];
    const box = $("#quotes"), ppl = $("#people");
    if (!V.length) { ppl.innerHTML = ""; box.innerHTML = `<p class="empty">content/voices.json 에 발언을 추가하면 여기에 날짜순으로 쌓입니다.</p>`; return; }
    const people = [...new Map(V.map((v) => [v.person, v])).values()];
    const hue = (s) => [...s].reduce((a, c) => a + c.charCodeAt(0), 0) % 360;
    const av = (p, big) => `<span class="av" style="background:hsl(${hue(p)} 45% 42%)">${esc(p.slice(0, big ? 2 : 1))}</span>`;
    ppl.innerHTML = `<button type="button" data-p="all" aria-pressed="${who === "all"}"><span class="av" style="background:var(--muted)">∗</span>전체</button>` + people.map((v) => `<button type="button" data-p="${esc(v.person)}" aria-pressed="${who === v.person}">${av(v.person)}${esc(v.person)}</button>`).join("");
    ppl.onclick = (e) => { const b = e.target.closest("button"); if (!b) return; who = b.dataset.p; voices(); };
    const list = V.filter((v) => who === "all" || v.person === who).sort((a, b) => (a.date < b.date ? 1 : -1));
    box.innerHTML = list.map((v) => `<article class="q">${av(v.person, true)}<div style="min-width:0"><div class="meta"><b>${esc(v.person)}</b><span>${esc(v.role || "")}</span><span class="num">${esc(v.date)}</span></div><p>${esc(v.summary)}</p>${v.source ? `<a class="src" href="${esc(v.source)}" target="_blank" rel="noopener">출처 ↗</a>` : ""}</div></article>`).join("");
  }

  /* ── 시작 ── */
  async function boot() {
    const [status, thermoD, heat, cal, btcD, earn, notesD, voicesD, hlD, volD, naverD] = await Promise.all(
      ["data/status.json", "data/thermometer.json", "data/heatmap.json", "data/calendar.json", "data/btc.json", "data/earnings.json", "content/notes.json", "content/voices.json", "data/highs_lows.json", "data/volume_surge.json", "data/naver_codes.json"].map(load));
    Object.assign(D, { status, thermo: thermoD, heat, cal, btc: btcD, earn, notes: notesD, voices: voicesD, hl: hlD, vol: volD, naver: naverD });
    stamp(); notes();
    seg($("#thermo-seg"), [["us", "미국"], ["kr", "한국"]], thermoMkt, (v) => { thermoMkt = v; STORE.set("thermo", v); thermo(); });
    seg($("#hm-mkt"), [["sp500", "S&P 500"], ["dow", "다우 30"], ["ndx", "나스닥 100"], ["kospi", "코스피"], ["etf", "ETF"]], hmMkt, (v) => { hmMkt = v; STORE.set("hmMkt", v); heatmap(); });
    seg($("#hm-col"), [["us", "상승 초록"], ["kr", "상승 빨강"]], hmCol, (v) => { hmCol = v; STORE.set("hmCol", v); heatmap(); });
    seg($("#hm-per"), [["d1", "1일"], ["w1", "1주"], ["m1", "1개월"]], hmPer, (v) => { hmPer = v; STORE.set("hmPer", v); heatmap(); });
    seg($("#cal-f"), [["all", "전체"], ["macro", "거시·지표"], ["주도", "주도"], ["방어", "방어"], ["탐색", "탐색"]], calFilter, (v) => { calFilter = v; STORE.set("calF", v); calendar(); });
    seg($("#cal-v"), [["cal", "달력"], ["list", "목록"]], calView, (v) => { calView = v; STORE.set("calV", v); calendar(); });
    seg($("#btc-w"), [["24h", "24시간"], ["3d", "3일"], ["7d", "7일"]], btcWin, (v) => { btcWin = v; STORE.set("btcW", v); btc(); });
    seg($("#hl-kind"), Object.entries(HL_LABEL), hlKind, (v) => { hlKind = v; STORE.set("hlKind", v); highsLows(); });
    seg($("#hl-idx"), [["all", "전체"], ["S&P", "S&P 500"], ["NDX", "나스닥100"]], hlIdx, (v) => { hlIdx = v; STORE.set("hlIdx", v); highsLows(); });
    seg($("#vol-kind"), Object.entries(VOL_LABEL), volKind, (v) => { volKind = v; STORE.set("volKind", v); volumeSurge(); });
    seg($("#vol-idx"), [["all", "전체"], ["S&P", "S&P 500"], ["NDX", "나스닥100"]], volIdx, (v) => { volIdx = v; STORE.set("volIdx", v); volumeSurge(); });
    rerender.push(thermo, heatmap, highsLows, volumeSurge, calendar, btc, earnings, voices);
    rerender.forEach((f) => { try { f(); } catch (e) { console.error(e); } });
    let rt; addEventListener("resize", () => { clearTimeout(rt); rt = setTimeout(() => { heatmap(); btc(); thermo(); }, 150); });
    matchMedia("(prefers-color-scheme: dark)").addEventListener?.("change", () => rerender.forEach((f) => f()));
    new MutationObserver(() => rerender.forEach((f) => f())).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    if (!(btcD && btcD.sample)) { pollBTC(); setInterval(pollBTC, 5 * 60e3); }
    if (!window.__DATA__) liveRefresh();
  }

  /* ── 장중: 열 때 갱신 요청 + 새 데이터 확인 ── */
  function usOpenNow() {
    const o = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour12: false, weekday: "short", hour: "2-digit", minute: "2-digit" }).formatToParts(new Date()).map((p) => [p.type, p.value]));
    const m = (Number(o.hour) % 24) * 60 + Number(o.minute);
    return !["Sat", "Sun"].includes(o.weekday) && m >= 570 && m < 960;
  }
  function pill(text) {
    let el = $("#live-pill");
    if (!el) { el = document.createElement("span"); el.id = "live-pill"; el.className = "live-pill"; $("#stamp").after(el); }
    el.hidden = !text; el.textContent = text || "";
  }
  async function checkNew() {
    const s = await load("data/status.json");
    if (s && JSON.stringify(s) !== JSON.stringify(D.status)) { location.reload(); return true; }
    return false;
  }
  let polling = null;
  function waitForNew() {
    if (polling) return;
    let n = 0;
    polling = setInterval(async () => { if ((await checkNew()) || ++n >= 20) { clearInterval(polling); polling = null; pill(usOpenNow() ? "장중" : ""); } }, 30e3);
  }
  async function requestRefresh(manual) {
    const open = usOpenNow();
    if (!open || !WORKER_URL) {
      if (manual) { pill("최신 데이터 불러오는 중…"); location.reload(); }
      else if (open) pill("장중");
      return;
    }
    if (manual) pill("갱신 요청 중…");
    try {
      const r = await fetch(WORKER_URL.replace(/\/$/, "") + "/refresh", { cache: "no-store" });
      const j = await r.json();
      if (j.state === "started" || j.state === "running") { pill("장중 갱신 중 · 3~5분 뒤 자동 반영"); waitForNew(); }
      else if (j.state === "fresh") {
        if (manual && !(await checkNew())) pill("장중 · 이미 최신 데이터 (10분 내 갱신)");
        else if (!manual) pill("장중 · 최근 10분 내 갱신됨");
      } else if (j.state === "closed") { if (manual) location.reload(); }
      else pill("갱신 요청 실패 · 예약 갱신은 계속됩니다");
    } catch {
      if (manual) location.reload();
    }
  }
  function liveRefresh() {
    const open = usOpenNow();
    requestRefresh(false);
    // 열어 둔 동안: 장중 2분, 그 외 10분마다 새 데이터 확인
    setInterval(checkNew, (open ? 2 : 10) * 60e3);
    // 제목(마켓 계측소)을 누르면 갱신
    const brand = $(".brand");
    if (brand) {
      brand.title = "눌러서 새로 고침 (미국 장중에는 갱신 요청)";
      brand.addEventListener("click", (e) => { e.preventDefault(); scrollTo({ top: 0 }); requestRefresh(true); });
    }
  }
  boot();
})();
