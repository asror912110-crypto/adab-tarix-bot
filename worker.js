// Adab School · Yakka o'yin: sahifa (GitHub'dan, D1 keshi bilan) + reyting, jonli musobaqa va admin API (D1).
const SRC = "https://raw.githubusercontent.com/asror912110-crypto/adab-tarix-bot/oyin/";
const TTL = 60_000;
const LQ = 20, SLOT = 18_000;            // jonli musobaqa: 20 savol, har biri 15 s javob + 3 s ko'rsatish
let mem = null, og = null;               // {v, ts}
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
const EV = /^(?:sinov-[a-z0-9]{1,8}(?:-s[a-z0-9]{1,8})?|jonli-[a-z0-9]{1,8}-s[a-z0-9]{1,8}-t[a-z0-9]{1,8})$/, PID = /^[a-z0-9]{8,24}$/;
const today = () => new Date(Date.now() + 5 * 3600e3).toISOString().slice(0, 10);
const evKey = ev => /^sinov-[a-z0-9]+$/.test(ev) ? ev + "@" + today() : ev;
const liveStart = ev => ev.startsWith("jonli-") ? parseInt(ev.split("-")[3].slice(1), 36) * 60_000 : 0;
const int = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
const clean = s => String(s).replace(/[\u0000-\u001f\u007f<>]/g, "").trim().slice(0, 24);
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, "0")).join("");
const rnd = n => hex(crypto.getRandomValues(new Uint8Array(n)));

async function refresh(env) {
  const r = await fetch((env.SRC || SRC) + "index.html?t=" + Date.now(), { cf: { cacheTtl: 0 } });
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
async function ogImage(env) {
  if (!og || Date.now() - og.ts > 3600e3) {
    const r = await fetch((env.SRC || SRC) + "og.png");
    if (!r.ok) return new Response("Topilmadi", { status: 404 });
    og = { v: await r.arrayBuffer(), ts: Date.now() };
  }
  return new Response(og.v, { headers: { "content-type": "image/png", "cache-control": "public, max-age=86400" } });
}
async function isAdmin(env, req) {
  const m = /^Bearer ([a-f0-9]{48})$/.exec(req.headers.get("authorization") || "");
  if (!m) return false;
  const s = await env.DB.prepare("SELECT exp FROM sess WHERE tok=?1").bind(m[1]).first();
  return !!s && s.exp > Date.now();
}
async function board(env, key, pid, adm) {
  const top = await env.DB.prepare("SELECT pid,name,score,ok,n,secs FROM scores WHERE ev=?1 ORDER BY ok DESC, score DESC, ts ASC LIMIT 50").bind(key).all();
  const tot = await env.DB.prepare("SELECT COUNT(*) c FROM scores WHERE ev=?1").bind(key).first();
  const out = { now: Date.now(), total: tot.c, me: null };
  if (key.startsWith("jonli-")) out.joined = (await env.DB.prepare("SELECT COUNT(*) c FROM joins WHERE ev=?1").bind(key).first()).c;
  if (pid) { const m = await env.DB.prepare("SELECT score,ok,n,secs,ts FROM scores WHERE ev=?1 AND pid=?2").bind(key, pid).first();
    if (m) { const r = await env.DB.prepare("SELECT COUNT(*) c FROM scores WHERE ev=?1 AND (ok>?2 OR (ok=?2 AND score>?3) OR (ok=?2 AND score=?3 AND ts<?4))").bind(key, m.ok, m.score, m.ts).first(); out.me = { rank: r.c + 1, score: m.score, ok: m.ok, n: m.n, secs: m.secs }; } }
  out.top = top.results.map(r => { const o = { name: r.name, score: r.score, ok: r.ok, n: r.n, secs: r.secs, me: !!pid && r.pid === pid }; if (adm) o.rid = r.pid; return o; });
  return out;
}
async function pwHash(pw, salt) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(pw), "PBKDF2", false, ["deriveBits"]);
  return hex(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: new TextEncoder().encode(salt), iterations: 100000 }, k, 256));
}
const aget = async (env, k) => (await env.DB.prepare("SELECT v FROM admin WHERE k=?1").bind(k).first())?.v ?? null;
const aset = (env, k, v) => env.DB.prepare("INSERT INTO admin(k,v) VALUES(?1,?2) ON CONFLICT(k) DO UPDATE SET v=?2").bind(k, String(v)).run();
async function newSession(env) {
  const tok = rnd(24);
  await env.DB.batch([env.DB.prepare("DELETE FROM sess WHERE exp<?1").bind(Date.now()), env.DB.prepare("INSERT INTO sess(tok,exp) VALUES(?1,?2)").bind(tok, Date.now() + 30 * 864e5)]);
  return tok;
}
async function admin(env, req, path) {
  if (path === "state" && req.method === "GET") return json({ set: !!(await aget(env, "hash")), ok: await isAdmin(env, req) });
  if (req.method !== "POST") return json({ err: "bad" }, 400);
  const b = await req.json().catch(() => null);
  if (!b) return json({ err: "bad" }, 400);
  if (path === "setup" || path === "login") {
    if (typeof b.pw !== "string" || b.pw.length < 8 || b.pw.length > 100) return json({ err: "short" }, 400);
    const cur = await aget(env, "hash");
    if (path === "setup") {
      if (cur) return json({ err: "set" }, 409);
      const salt = rnd(16);
      await aset(env, "salt", salt); await aset(env, "hash", await pwHash(b.pw, salt));
      return json({ token: await newSession(env) });
    }
    if (!cur) return json({ err: "unset" }, 409);
    const fails = +(await aget(env, "fails") || 0), ft = +(await aget(env, "failts") || 0);
    if (fails >= 8 && Date.now() - ft < 3600e3) return json({ err: "locked" }, 429);
    if (await pwHash(b.pw, await aget(env, "salt")) !== cur) { await aset(env, "fails", (Date.now() - ft < 3600e3 ? fails : 0) + 1); await aset(env, "failts", Date.now()); return json({ err: "wrong" }, 403); }
    await aset(env, "fails", 0);
    return json({ token: await newSession(env) });
  }
  if (!(await isAdmin(env, req))) return json({ err: "auth" }, 401);
  if (path === "events") {
    const r = await env.DB.prepare("SELECT ev, COUNT(*) total, MAX(ts) last FROM scores GROUP BY ev ORDER BY last DESC LIMIT 60").all();
    return json({ events: r.results });
  }
  if (path === "rows") {
    if (typeof b.key !== "string" || !/^[a-z0-9@-]{5,60}$/.test(b.key)) return json({ err: "bad" }, 400);
    const r = await env.DB.prepare("SELECT name,ok,n,score,secs,ts FROM scores WHERE ev=?1 ORDER BY ok DESC, score DESC, ts ASC LIMIT 5000").bind(b.key).all();
    return json({ rows: r.results });
  }
  if (typeof b.ev !== "string" || !EV.test(b.ev)) return json({ err: "bad" }, 400);
  const key = evKey(b.ev);
  if (path === "del") {
    if (typeof b.pid !== "string" || !PID.test(b.pid)) return json({ err: "bad" }, 400);
    await env.DB.batch([env.DB.prepare("DELETE FROM scores WHERE ev=?1 AND pid=?2").bind(key, b.pid), env.DB.prepare("DELETE FROM joins WHERE ev=?1 AND pid=?2").bind(key, b.pid),
      env.DB.prepare("INSERT OR IGNORE INTO banned(ev,pid) VALUES(?1,?2)").bind(key, b.pid)]);
    return json(await board(env, key, "", true));
  }
  return json({ err: "bad" }, 400);
}
export default {
  async fetch(req, env, ctx) {
    const u = new URL(req.url), p = u.pathname;
    try {
      if (p === "/api/now") return json({ now: Date.now() });
      if ((p === "/api/score" || p === "/api/join") && req.method === "POST") {
        if ((req.headers.get("content-length") | 0) > 2000) return json({ err: "big" }, 413);
        const b = await req.json().catch(() => null);
        if (!b || typeof b.ev !== "string" || !EV.test(b.ev) || typeof b.pid !== "string" || !PID.test(b.pid) || typeof b.name !== "string") return json({ err: "bad" }, 400);
        const name = clean(b.name), key = evKey(b.ev), t0 = liveStart(b.ev), now = Date.now();
        if (!name) return json({ err: "bad" }, 400);
        if (await env.DB.prepare("SELECT 1 FROM banned WHERE ev=?1 AND pid=?2").bind(key, b.pid).first()) return json(await board(env, key, b.pid));
        if (p === "/api/join") {
          if (!t0 || now > t0 + LQ * SLOT) return json({ err: "closed" }, 409);
          const c = await env.DB.prepare("SELECT COUNT(*) c FROM joins WHERE ev=?1").bind(key).first();
          if (c.c < 5000) await env.DB.prepare("INSERT INTO joins(ev,pid,name,ts) VALUES(?1,?2,?3,?4) ON CONFLICT(ev,pid) DO UPDATE SET name=excluded.name").bind(key, b.pid, name, now).run();
          return json(await board(env, key, b.pid));
        }
        if (!int(b.n, 1, 30) || !int(b.ok, 0, b.n) || !int(b.score, 0, b.ok * 1100) || !int(b.secs, 0, 3600)) return json({ err: "bad" }, 400);
        if (t0 && (b.n !== LQ || now < t0 + SLOT || now > t0 + LQ * SLOT + 1_800_000)) return json({ err: "closed" }, 409);
        const cnt = await env.DB.prepare("SELECT COUNT(*) c FROM scores WHERE ev=?1").bind(key).first();
        if (cnt.c < 5000) {
          const daily = key !== b.ev;
          const sql = daily
            ? "INSERT INTO scores(ev,pid,name,score,ok,n,secs,ts) VALUES(?1,?2,?3,?4,?5,?6,?7,?8) ON CONFLICT(ev,pid) DO UPDATE SET name=excluded.name, score=excluded.score, ok=excluded.ok, n=excluded.n, secs=excluded.secs, ts=excluded.ts WHERE excluded.ok>scores.ok OR (excluded.ok=scores.ok AND excluded.score>scores.score)"
            : "INSERT OR IGNORE INTO scores(ev,pid,name,score,ok,n,secs,ts) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)";
          await env.DB.prepare(sql).bind(key, b.pid, name, b.score, b.ok, b.n, b.secs, now).run();
        }
        return json(await board(env, key, b.pid));
      }
      if (p === "/api/board" && req.method === "GET") {
        const ev = u.searchParams.get("ev") || "", pid = u.searchParams.get("pid") || "";
        if (!EV.test(ev)) return json({ err: "bad" }, 400);
        return json(await board(env, evKey(ev), PID.test(pid) ? pid : "", await isAdmin(env, req)));
      }
      if (p.startsWith("/api/admin/")) return await admin(env, req, p.slice(11));
      if (p === "/" || p === "/index.html") return await page(env, ctx);
      if (p === "/og.png") return await ogImage(env);
      if (p === "/robots.txt") return new Response("User-agent: *\nAllow: /\n", { headers: { "content-type": "text/plain" } });
      return new Response("Topilmadi", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
    } catch (e) {
      return p.startsWith("/api/") ? json({ err: "server" }, 500) : new Response("Sahifa vaqtincha ochilmadi. Birozdan keyin qayta urinib ko'ring.", { status: 503, headers: { "content-type": "text/plain; charset=utf-8" } });
    }
  }
};
