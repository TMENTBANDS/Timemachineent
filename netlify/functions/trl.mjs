// Total Request Live song-request API (the page at /trl).
// Guests scan an event's QR code, pick a song from the Time Machine song list and it joins a
// first-come, first-served request queue. The band logs in with the same names and PINs as the
// karaoke sign-up (/api/lbk/login); this file only reads the shared "hosts" and "config" docs.
// Shonna (admin) sets up events and picks which songs guests can request (the "off" list).
import { getStore } from "@netlify/blobs";
import crypto from "node:crypto";

const MAX_PER_EVENT = 800;
const CODE_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

const store = () => getStore({ name: "lbk", consistency: "strong" });
const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { "content-type": "application/json", "cache-control": "no-store" },
});
const fail = (msg, status = 400) => json({ error: msg }, status);
const clean = (s, n) => String(s ?? "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, n);
const safeEq = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const codeOf = (c) => String(c || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);
// A song's key: "artist|title", lowercased. The page builds keys the same way.
const keyOf = (artist, title) => (String(artist) + "|" + String(title)).toLowerCase().trim();

// Read-modify-write with an etag check so two phones never overwrite each other.
async function update(key, fallback, fn) {
  const s = store();
  for (let i = 0; i < 8; i++) {
    const cur = await s.getWithMetadata(key, { type: "json" });
    const data = cur ? cur.data : structuredClone(fallback);
    const out = await fn(data);
    if (out && out.__error) return out;
    const res = cur ? await s.setJSON(key, data, { onlyIfMatch: cur.etag }) : await s.setJSON(key, data, { onlyIfNew: true });
    if (res.modified) return out ?? data;
    await new Promise((r) => setTimeout(r, 40 + Math.random() * 120));
  }
  return { __error: "The list is busy. Try again.", status: 503 };
}

// Same login as /signup: a token signed with the shared secret, tied to the person's current PIN.
async function auth(token) {
  if (!token || typeof token !== "string" || !token.includes(".")) return null;
  const cfg = await store().get("config", { type: "json" });
  if (!cfg || !cfg.secret) return null;
  const [body, mac] = token.split(".");
  const want = crypto.createHmac("sha256", cfg.secret).update(body).digest("base64url");
  if (!safeEq(mac, want)) return null;
  let p; try { p = JSON.parse(Buffer.from(body, "base64url").toString()); } catch { return null; }
  if (p.exp < Date.now()) return null;
  const doc = (await store().get("hosts", { type: "json" })) || { hosts: [] };
  const h = doc.hosts.find((x) => x.id === p.hid && x.active !== false);
  if (!h || (h.pinVer || 0) !== (p.v || 0)) return null;
  return h;
}

const EVENTS = "trl/events";
const SONGS = "trl/songs"; // { off: ["artist|title", ...] } songs guests can't request. Everything else is on.
const linePath = (code) => "trl/line/" + code;
const loadEvents = async () => ((await store().get(EVENTS, { type: "json" })) || { events: [] }).events;
const loadLine = async (code) => (await store().get(linePath(code), { type: "json" })) || { entries: [] };
const loadOff = async () => ((await store().get(SONGS, { type: "json" })) || { off: [] }).off;
const eventView = (e) => ({ id: e.id, name: e.name, date: e.date, venue: e.venue || "", status: e.status });

const sorted = (d) => d.entries.slice().sort((a, b) => a.pos - b.pos);
const waiting = (d) => sorted(d).filter((x) => x.status === "waiting");
const pub = (e) => ({ id: e.id, name: e.name, song: e.song, artist: e.artist, status: e.status, pos: e.pos,
  at: e.at, by: e.by || null, doneAt: e.doneAt || null, band: !!e.band });
const lineView = (ev, d, off) => ({ event: eventView(ev), entries: sorted(d).map(pub), off });

export default async (req) => {
  const url = new URL(req.url);
  const route = url.pathname.replace(/^\/api\/trl\/?/, "");
  let body = {};
  if (req.method === "POST") { try { body = await req.json(); } catch { return fail("Bad request."); } }

  try {
    // ---------- guests ----------
    if (route === "line" && req.method === "GET") {
      const code = codeOf(url.searchParams.get("code"));
      const ev = (await loadEvents()).find((x) => x.id === code);
      if (!ev) return fail("We couldn't find that event. Check the code with the band.", 404);
      return json(lineView(ev, await loadLine(code), await loadOff()));
    }
    if (route === "songlist" && req.method === "GET") return json({ off: await loadOff() });
    if (route === "request" && req.method === "POST") {
      const code = codeOf(body.code);
      const ev = (await loadEvents()).find((x) => x.id === code);
      if (!ev) return fail("We couldn't find that event.", 404);
      if (ev.status === "closed") return fail("Requests for " + ev.name + " are closed. Thanks for rocking with us!", 409);
      if (ev.status === "paused") return fail("The band has paused requests for a bit. Try again in a few minutes.", 409);
      const name = clean(body.name, 30), song = clean(body.song, 120), artist = clean(body.artist, 120), device = clean(body.device, 64);
      if (!song || !device) return fail("Pick a song.");
      const off = await loadOff();
      if (off.includes(keyOf(artist, song))) return fail("That song isn't available to request tonight. Pick another one.", 409);
      const out = await update(linePath(code), { entries: [] }, (d) => {
        if (d.entries.length >= MAX_PER_EVENT) return { __error: "The request list is full. Come see the band.", status: 409 };
        const mine = d.entries.find((x) => x.device === device && x.status === "waiting");
        if (mine) return { __error: "You've already sent " + mine.song + " to the band. You can request another song once the band gets to it.", status: 409, id: mine.id };
        const dup = d.entries.find((x) => x.status === "waiting" && keyOf(x.artist, x.song) === keyOf(artist, song));
        if (dup) return { __error: song + " has already been requested. Good taste! Pick another song.", status: 409 };
        const e = { id: crypto.randomUUID().slice(0, 12), name, song, artist, device, status: "waiting", pos: Date.now(), at: new Date().toISOString() };
        d.entries.push(e);
        return { ok: true, id: e.id };
      });
      if (out.__error) return json({ error: out.__error, id: out.id }, out.status);
      return json({ ok: true, id: out.id, ...lineView(ev, await loadLine(code), off) });
    }
    // Guest cancels their own request.
    if (route === "cancel" && req.method === "POST") {
      const code = codeOf(body.code), device = clean(body.device, 64);
      const ev = (await loadEvents()).find((x) => x.id === code);
      if (!ev) return fail("We couldn't find that event.", 404);
      const out = await update(linePath(code), { entries: [] }, (d) => {
        const e = d.entries.find((x) => x.id === body.id && x.device === device);
        if (!e) return { __error: "We couldn't find your request.", status: 404 };
        if (e.status === "waiting") Object.assign(e, { status: "cancelled", by: "Cancelled by guest", doneAt: new Date().toISOString() });
        return { ok: true };
      });
      if (out.__error) return fail(out.__error, out.status);
      return json(lineView(ev, await loadLine(code), await loadOff()));
    }

    // ---------- band ----------
    const me = await auth(req.headers.get("x-host-token") || body.token);
    if (!me) return fail("Please log in again.", 401);

    if (route === "events" && req.method === "GET") {
      const all = await loadEvents();
      const list = all.filter((e) => url.searchParams.get("all") === "1" || e.status !== "closed")
        .sort((a, b) => (a.date || "").localeCompare(b.date || "") || a.name.localeCompare(b.name));
      return json({ events: list.map(eventView), admin: !!me.admin });
    }
    if (route === "events" && req.method === "POST") {
      // Anyone in the band can pause or resume requests for a show; only Shonna sets up and closes events.
      if (!me.admin && body.op !== "pause" && body.op !== "resume") return fail("Only Shonna can set up events.", 403);
      let made = null;
      const out = await update(EVENTS, { events: [] }, (d) => {
        if (body.op === "add" || body.op === "edit") {
          const name = clean(body.name, 60), venue = clean(body.venue, 120), date = String(body.date || "");
          if (!name) return { __error: "Add the event name.", status: 400 };
          if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { __error: "Pick the event date.", status: 400 };
          if (body.op === "add") {
            let id; do { id = Array.from(crypto.randomBytes(5), (b) => CODE_CHARS[b % CODE_CHARS.length]).join(""); } while (d.events.some((x) => x.id === id));
            made = { id, name, date, venue, status: "open", created: new Date().toISOString(), by: me.name };
            d.events.push(made);
          } else {
            const e = d.events.find((x) => x.id === codeOf(body.id));
            if (!e) return { __error: "That event isn't on the list.", status: 404 };
            Object.assign(e, { name, date, venue });
          }
          return { ok: true };
        }
        const e = d.events.find((x) => x.id === codeOf(body.id));
        if (!e) return { __error: "That event isn't on the list.", status: 404 };
        if (body.op === "delete") { d.events = d.events.filter((x) => x !== e); return { ok: true, deleted: e.id }; }
        if (body.op === "close") e.status = "closed";
        else if (body.op === "reopen" || body.op === "resume") e.status = "open";
        else if (body.op === "pause") { if (e.status === "closed") return { __error: "Requests for this event are closed.", status: 409 }; e.status = "paused"; }
        else return { __error: "Unknown request.", status: 400 };
        return { ok: true };
      });
      if (out.__error) return fail(out.__error, out.status);
      if (out.deleted) await store().delete(linePath(out.deleted));
      return json({ ok: true, id: made ? made.id : null, events: (await loadEvents()).map(eventView) });
    }
    // Shonna turns songs on and off for guests. The page sends the full "off" list.
    if (route === "songs" && req.method === "POST") {
      if (!me.admin) return fail("Only Shonna can change the song list.", 403);
      if (!Array.isArray(body.off)) return fail("Bad request.");
      const off = [...new Set(body.off.map((k) => clean(k, 260).toLowerCase()).filter(Boolean))].slice(0, 5000);
      await store().setJSON(SONGS, { off, at: new Date().toISOString(), by: me.name });
      return json({ ok: true, off });
    }
    // Run the queue for one event.
    if (route === "band" && req.method === "POST") {
      const code = codeOf(body.code);
      const ev = (await loadEvents()).find((x) => x.id === code);
      if (!ev) return fail("We couldn't find that event.", 404);
      const out = await update(linePath(code), { entries: [] }, (d) => {
        const at = new Date().toISOString();
        if (body.action === "add") { // band adds a request by hand (shouted from the floor, etc.)
          const song = clean(body.song, 120), artist = clean(body.artist, 120), name = clean(body.name, 30);
          if (!song) return { __error: "Add a song.", status: 400 };
          const act = waiting(d);
          const pos = body.where === "top" && act.length ? act[0].pos - 1 : Date.now();
          d.entries.push({ id: crypto.randomUUID().slice(0, 12), name, song, artist, band: true, status: "waiting", pos, at, by: me.name });
          return { ok: true };
        }
        const e = d.entries.find((x) => x.id === body.id);
        if (!e) return { __error: "That request isn't on the list anymore.", status: 404 };
        const stamp = { by: me.name, doneAt: at };
        if (body.action === "played") Object.assign(e, { status: "played" }, stamp);
        else if (body.action === "skip") Object.assign(e, { status: "skipped" }, stamp);
        else if (body.action === "back") {
          const act = waiting(d).filter((x) => x.id !== e.id);
          e.pos = act.length ? act[act.length - 1].pos + 1 : Date.now(); e.status = "waiting";
          delete e.by; delete e.doneAt;
        } else if (body.action === "next") {
          const act = waiting(d).filter((x) => x.id !== e.id);
          if (e.status !== "waiting") return { __error: "That request was already played or removed.", status: 409 };
          e.pos = act.length ? act[0].pos - 1 : e.pos;
        } else if (body.action === "up" || body.action === "down") {
          const act = waiting(d), i = act.findIndex((x) => x.id === e.id), j = body.action === "up" ? i - 1 : i + 1;
          if (i < 0 || !act[j]) return { ok: true };
          const p = act[j].pos; act[j].pos = e.pos; e.pos = p === e.pos ? p + (body.action === "up" ? -1 : 1) : p;
        } else return { __error: "Unknown action.", status: 400 };
        return { ok: true };
      });
      if (out.__error) return fail(out.__error, out.status);
      return json(lineView(ev, await loadLine(code), await loadOff()));
    }
    return fail("Not found.", 404);
  } catch (err) {
    console.error(err);
    return fail("Something went wrong. Try again.", 500);
  }
};

export const config = { path: "/api/trl/*" };
