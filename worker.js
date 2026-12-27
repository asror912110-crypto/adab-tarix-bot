// Adab School · Yakka o'yin: sahifa (GitHub'dan, D1 keshi bilan) + jonli reyting API (D1).
const SRC = "https://raw.githubusercontent.com/asror912110-crypto/adab-tarix-bot/oyin/index.html";
const TTL = 60_000;
let mem = null; // {v, ts}
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
const EV = /^sinov-[a-z0-9]{1,8}(-s[a-z0-9]{1,8})?$/, PID = /^[a-z0-9]{8,24}$/;
const evKey = ev => ev.split("-").length === 3 ? ev : ev + "@" + new Date(Date.now() + 5 * 3600e3).toISOString().slice(0, 10);
const int = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;

async function refresh(env) {
  const r = await fetch(SRC + "?t=" + Date.now(), { cf: { cacheTtl: 0 } });
  if (!r.ok) throw new Error("src " + r.status);
  const v = await r.text();
  if (v.length < 10000 || !v.startsWith("<!DOCTYPE html>")) throw new Error("src bad");
  mem = { v, ts: Date.now() };
  await env.DB.prepare("INSERT INTO site(k,v,ts) VALUES('index',?1,?2) ON CONFLICT(k) DO UPDATE SET v=?1, ts=?2").bind(v, mem.ts).run();
  return mem;
}
async function page(env, ctx) {
  if (!mem) { const row = await env.DB.prepare("SELECT v,ts FROM site WHERE k='index'").first(); if (row) mem = { v: row.v, ts: row.ts }; }
  if (!mem) await refresh(env);
  else if (Date.now() - mem.ts > TTL) { mem.ts = Date.now() - TTL + 15000; ctx.waitUntil(refresh(env).catch(() => {})); }
  return new Response(mem.v, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache", "x-content-type-options": "nosniff", "referrer-policy": "strict-origin-when-cross-origin" } });
}
async function board(env, key, pid) {
  const top = await env.DB.prepare("SELECT pid,name,score,ok,n,secs FROM scores WHERE ev=?1 ORDER BY score DESC, secs ASC, ts ASC LIMIT 50").bind(key).all();
  const tot = await env.DB.prepare("SELECT COUNT(*) c FROM scores WHERE ev=?1").bind(key).first();
  let me = null;
  if (pid) { const m = await env.DB.prepare("SELECT score,ok,n,secs,ts FROM scores WHERE ev=?1 AND pid=?2").bind(key, pid).first();
    if (m) { const r = await env.DB.prepare("SELECT COUNT(*) c FROM scores WHERE ev=?1 AND (score>?2 OR (score=?2 AND secs<?3) OR (score=?2 AND secs=?3 AND ts<?4))").bind(key, m.score, m.secs, m.ts).first(); me = { rank: r.c + 1, score: m.score, ok: m.ok, n: m.n, secs: m.secs }; } }
  return { total: tot.c, me, top: top.results.map(r => ({ name: r.name, score: r.score, ok: r.ok, n: r.n, secs: r.secs, me: !!pid && r.pid === pid })) };
}
export default {
  async fetch(req, env, ctx) {
    const u = new URL(req.url);
    try {
      if (u.pathname === "/api/score" && req.method === "POST") {
        if ((req.headers.get("content-length") | 0) > 2000) return json({ err: "big" }, 413);
        const b = await req.json().catch(() => null);
        if (!b || typeof b.ev !== "string" || !EV.test(b.ev) || typeof b.pid !== "string" || !PID.test(b.pid) || typeof b.name !== "string") return json({ err: "bad" }, 400);
        const name = b.name.replace(/[\u0000-\u001f\u007f<>]/g, "").trim().slice(0, 24);
        if (!name || !int(b.n, 1, 30) || !int(b.ok, 0, b.n) || !int(b.score, 0, b.ok * 1100) || !int(b.secs, 0, 3600)) return json({ err: "bad" }, 400);
        const key = evKey(b.ev), seeded = key === b.ev;
        const cnt = await env.DB.prepare("SELECT COUNT(*) c FROM scores WHERE ev=?1").bind(key).first();
        if (cnt.c < 5000) {
          const sql = seeded
            ? "INSERT OR IGNORE INTO scores(ev,pid,name,score,ok,n,secs,ts) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)"
            : "INSERT INTO scores(ev,pid,name,score,ok,n,secs,ts) VALUES(?1,?2,?3,?4,?5,?6,?7,?8) ON CONFLICT(ev,pid) DO UPDATE SET name=excluded.name, score=excluded.score, ok=excluded.ok, n=excluded.n, secs=excluded.secs, ts=excluded.ts WHERE excluded.score>scores.score";
          await env.DB.prepare(sql).bind(key, b.pid, name, b.score, b.ok, b.n, b.secs, Date.now()).run();
        }
        return json(await board(env, key, b.pid));
      }
      if (u.pathname === "/api/board" && req.method === "GET") {
        const ev = u.searchParams.get("ev") || "", pid = u.searchParams.get("pid") || "";
        if (!EV.test(ev)) return json({ err: "bad" }, 400);
        return json(await board(env, evKey(ev), PID.test(pid) ? pid : ""));
      }
      if (u.pathname === "/" || u.pathname === "/index.html") return await page(env, ctx);
      if (u.pathname === "/robots.txt") return new Response("User-agent: *\nAllow: /\n", { headers: { "content-type": "text/plain" } });
      return new Response("Topilmadi", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
    } catch (e) {
      return u.pathname.startsWith("/api/") ? json({ err: "server" }, 500) : new Response("Sahifa vaqtincha ochilmadi. Birozdan keyin qayta urinib ko'ring.", { status: 503, headers: { "content-type": "text/plain; charset=utf-8" } });
    }
  }
};
