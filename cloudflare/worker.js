/**
 * 마켓 계측소 — 갱신 신호기 (Cloudflare Worker)
 *
 * 1) 예약: Cron Trigger "5,35 * * * *" (매시 05분·35분) 한 개로 아래를 모두 처리
 *    - 매시 05분            → BTC 청산맵 (하루 24번)
 *    - 미국 정규장 중 30분마다 → 장중 갱신 (live)
 *    - 뉴욕 16:05~16:35 사이  → 미국 장 마감 갱신 (us: 캘린더·실적·신고가 포함)
 *    - 한국 16:05 전후 (평일)  → 한국 장 마감 갱신 (kr)
 *    같은 시각에 겹치면 한 번의 실행으로 묶어서 보냅니다 (예: live,btc).
 *
 * 2) 사이트를 열 때: GET /refresh
 *    - 미국 장중이고, 실행 중인 갱신이 없고, 최근 10분 안에 갱신이 없으면 live 실행
 *
 * 필요한 설정 (Worker → Settings → Variables and Secrets)
 *    GH_TOKEN  (Secret) : GitHub 토큰 — market-station 저장소, Actions 읽기·쓰기 권한
 */
const REPO = "won292/market-station";
const WORKFLOW = "update.yml";
const SITE_ORIGIN = "https://won292.github.io";
const COOLDOWN_MIN = 10;

function partsIn(tz, d = new Date()) {
  const f = new Intl.DateTimeFormat("en-US", {
    timeZone: tz, hour12: false, weekday: "short", hour: "2-digit", minute: "2-digit",
  });
  const o = Object.fromEntries(f.formatToParts(d).map((p) => [p.type, p.value]));
  const h = Number(o.hour) % 24;
  return { weekday: o.weekday, mins: h * 60 + Number(o.minute) };
}
const isWeekday = (w) => !["Sat", "Sun"].includes(w);

function usOpen(d = new Date()) {
  const ny = partsIn("America/New_York", d);
  return isWeekday(ny.weekday) && ny.mins >= 570 && ny.mins < 960; // 09:30~16:00
}

function modesFor(d = new Date()) {
  const modes = [];
  const utcMin = d.getUTCMinutes();
  const ny = partsIn("America/New_York", d);
  const kr = partsIn("Asia/Seoul", d);
  if (usOpen(d)) modes.push("live");
  if (isWeekday(ny.weekday) && ny.mins >= 965 && ny.mins < 995) modes.push("us"); // 16:05~16:34
  if (isWeekday(kr.weekday) && kr.mins >= 960 && kr.mins < 990) modes.push("kr"); // 16:00~16:29
  if (utcMin < 30) modes.push("btc"); // 매시 05분 틱
  return modes;
}

async function gh(env, path, init = {}) {
  return fetch(`https://api.github.com/repos/${REPO}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${env.GH_TOKEN}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "market-station-worker",
      ...(init.headers || {}),
    },
  });
}

async function dispatch(env, mode) {
  const r = await gh(env, `/actions/workflows/${WORKFLOW}/dispatches`, {
    method: "POST",
    body: JSON.stringify({ ref: "main", inputs: { mode } }),
  });
  if (r.status !== 204) throw new Error(`dispatch ${r.status}: ${await r.text()}`);
}

async function recentState(env) {
  const r = await gh(env, `/actions/workflows/${WORKFLOW}/runs?per_page=5`);
  if (!r.ok) throw new Error(`runs ${r.status}`);
  const runs = (await r.json()).workflow_runs || [];
  if (runs.some((x) => x.status !== "completed")) return "running";
  const ok = runs.find((x) => x.conclusion === "success");
  if (ok && Date.now() - Date.parse(ok.updated_at) < COOLDOWN_MIN * 60e3) return "fresh";
  return "stale";
}

const cors = (origin) => ({
  "Access-Control-Allow-Origin": origin && origin.startsWith(SITE_ORIGIN) ? origin : SITE_ORIGIN,
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
});

export default {
  async scheduled(event, env, ctx) {
    const modes = modesFor(new Date(event.scheduledTime));
    if (!modes.length) return;
    ctx.waitUntil(dispatch(env, modes.join(",")));
  },

  async fetch(req, env) {
    const url = new URL(req.url);
    const h = cors(req.headers.get("Origin"));
    if (req.method === "OPTIONS") return new Response(null, { headers: h });
    const reply = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: h });

    if (url.pathname === "/refresh") {
      if (!usOpen()) return reply({ state: "closed" });
      try {
        const st = await recentState(env);
        if (st !== "stale") return reply({ state: st });
        await dispatch(env, "live");
        return reply({ state: "started" });
      } catch (e) {
        return reply({ state: "error", message: String(e.message || e) }, 502);
      }
    }
    if (url.pathname === "/check") {
      // 설정 점검용: 토큰이 맞는지, 지금 시각이면 어떤 갱신을 보낼지
      let token = "missing";
      if (env.GH_TOKEN) token = (await gh(env, "")).ok ? "ok" : "invalid";
      return reply({ token, us_open: usOpen(), modes_now: modesFor() });
    }
    return reply({ name: "market-station worker", routes: ["/refresh", "/check"] });
  },
};
