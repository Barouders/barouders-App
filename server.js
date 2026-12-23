"use strict";
/* Serveur de référence Barouders & Co : signalements de road-book + demandes d'aide.
   Aucune dépendance : Node >= 22.5 (node:sqlite). Voir README.md et API_SIGNALEMENTS.md. */
const http = require("node:http");
const crypto = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");
const PUSH = require("./push.js");

const CFG = {
  port: +process.env.PORT || 8787,
  db: process.env.DB_PATH || "barouders.db",
  origin: process.env.ALLOWED_ORIGIN || "*",          // en production : l'adresse exacte de l'application
  admin: process.env.ADMIN_TOKEN || "",               // vide = routes d'administration fermées
  helpEnabled: process.env.HELP_ENABLED === "1",      // demandes d'aide fermées par défaut (charte : test pilote + juriste)
  maxBody: 8 * 1024,
  postsPerHour: +process.env.POSTS_PER_HOUR || 30,
  hideAfterDenies: +process.env.HIDE_AFTER || 3,      // seuil à fixer avec les participants
  tempReportDays: +process.env.TEMP_DAYS || 60,
  helpHours: +process.env.HELP_HOURS || 24,
  helpKeepHoursAfterClose: +process.env.HELP_KEEP_H || 24,
  reportKeepDays: +process.env.REPORT_KEEP_DAYS || 365, // 12 mois proposés dans la charte
  blurDeg: 0.02,                                       // ~2 km
  vapidFile: process.env.VAPID_FILE || "vapid.json",   // clés Web Push : créées au premier lancement
  vapidSubject: process.env.VAPID_SUBJECT || "mailto:contact@example.org", // à remplacer par un vrai contact
  pushAnyHost: process.env.PUSH_ALLOW_ANY === "1",     // essais seulement
  pushPerDay: +process.env.PUSH_PER_DAY || 12,         // notifications maximum par appareil et par jour
};
const VAPID = PUSH.loadVapid(CFG.vapidFile);
const PUSH_HOSTS = /(^|\.)(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|push\.apple\.com|notify\.windows\.com)$/;

const db = new DatabaseSync(CFG.db);
db.exec(`
PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS reports(id TEXT PRIMARY KEY, rbkey TEXT NOT NULL, json TEXT NOT NULL, created INTEGER NOT NULL,
  expires INTEGER, confirms INTEGER DEFAULT 0, denies INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0);
CREATE INDEX IF NOT EXISTS rep_rb ON reports(rbkey, created);
CREATE TABLE IF NOT EXISTS votes(rid TEXT, voter TEXT, PRIMARY KEY(rid, voter));
CREATE TABLE IF NOT EXISTS help(id TEXT PRIMARY KEY, country TEXT, area TEXT, blat REAL, blon REAL, xlat REAL, xlon REAL,
  json TEXT NOT NULL, created INTEGER, expires INTEGER, status TEXT DEFAULT 'open', closed INTEGER, token TEXT, hidden INTEGER DEFAULT 0);
CREATE INDEX IF NOT EXISTS help_c ON help(country, status, expires);
CREATE TABLE IF NOT EXISTS replies(id TEXT PRIMARY KEY, hid TEXT, pseudo TEXT, msg TEXT, created INTEGER, rtoken TEXT, shared INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS travellers(id TEXT PRIMARY KEY, country TEXT, area TEXT, fromt INTEGER, tot INTEGER);
CREATE TABLE IF NOT EXISTS push_subs(endpoint TEXT PRIMARY KEY, p256dh TEXT, auth TEXT, device TEXT, lang TEXT, rb TEXT, regions TEXT, created INTEGER);
CREATE TABLE IF NOT EXISTS abuse(hid TEXT, voter TEXT, created INTEGER, PRIMARY KEY(hid, voter));
CREATE TABLE IF NOT EXISTS fire_levels(dest TEXT, zone TEXT, level INTEGER, label TEXT, valid_for TEXT, issued INTEGER, source TEXT, url TEXT, updated INTEGER, PRIMARY KEY(dest, zone, valid_for));
`);

const KINDS = ["closed_path","bridge_destroyed","blocked","ford_impassable","degraded_track","private_barrier","legal_ban","other"];
const DURS = ["permanent","temporary","unknown"];
const NEEDS = ["breakdown","stuck","tyre","fuel","tool_part","advice","other"];
const CONTACT = /([\w.+-]+@[\w-]+\.[\w.-]+)|(\+?\d[\d\s().-]{7,}\d)|(https?:\/\/)/i; // e-mail, téléphone, lien

const now = () => Date.now();
const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");
const rid = () => crypto.randomBytes(9).toString("base64url");
const norm = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
function rbKey(pub, title) {                              // même règle que l'application (recalculée, jamais crue)
  const p = norm(pub), t = String(title || "");
  const m = t.match(/\b(?:rb|road\s*book|tome)\s*0*(\d{1,3})\b/i);
  return p + "|" + (m ? "rb" + +m[1] : norm(t));
}
const str = (v, n) => (typeof v === "string" ? v.trim().slice(0, n) : "");
const num = (v) => (typeof v === "number" && isFinite(v) ? v : null);
const okLL = (lat, lon) => lat !== null && lon !== null && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;

// --- limitation de débit : en mémoire, l'adresse n'est jamais écrite sur disque ---
const salt = () => new Date().toISOString().slice(0, 10);   // le « sel » change chaque jour
const bucket = new Map();
function limited(ip) {
  const k = sha(ip + salt()), t = now(), a = (bucket.get(k) || []).filter((x) => t - x < 3600e3);
  if (a.length >= CFG.postsPerHour) { bucket.set(k, a); return true; }
  a.push(t); bucket.set(k, a); return false;
}
const voterOf = (ip) => sha("v" + ip + salt());

class Err extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const bad = (m) => new Err(400, m);

function readBody(req) {
  return new Promise((ok, ko) => {
    let n = 0, over = false; const chunks = [];
    req.on("data", (c) => { n += c.length; if (n > CFG.maxBody) { if (!over) { over = true; ko(new Err(413, "trop gros")); } } else chunks.push(c); });
    req.on("end", () => { if (over) return; try { ok(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}")); } catch { ko(bad("JSON invalide")); } });
    req.on("error", ko);
  });
}
function send(res, code, obj) {
  const b = JSON.stringify(obj);
  res.writeHead(code, { "content-type": "application/json; charset=utf-8", "access-control-allow-origin": CFG.origin,
    "access-control-allow-headers": "content-type, authorization, x-token, x-device", "access-control-allow-methods": "GET,POST,OPTIONS",
    "cache-control": "no-store", "x-content-type-options": "nosniff" });
  res.end(b);
}

// --- signalements de road-book ---
function checkReport(f) {
  const p = f && f.properties, g = f && f.geometry;
  if (!p || !g || g.type !== "Point" || !Array.isArray(g.coordinates)) throw bad("Feature Point attendu");
  if (!String(p.schema || "").startsWith("ba-roadbook-report/")) throw bad("schema inconnu");
  const lon = num(g.coordinates[0]), lat = num(g.coordinates[1]);
  if (!okLL(lat, lon)) throw bad("position invalide");
  const rb = p.roadbook || {}, title = str(rb.title, 120);
  if (!title) throw bad("titre du road-book manquant");
  const note = str(p.note, 500);
  if (CONTACT.test(note)) throw bad("la note ne doit contenir ni e-mail, ni téléphone, ni lien");
  const kind = KINDS.includes(p.kind) ? p.kind : "other", duration = DURS.includes(p.duration) ? p.duration : "unknown";
  const pub = str(rb.publisher, 60), t = now();
  const author = p.author ? str(String(p.author), 40) : null;
  if (author && CONTACT.test(author)) throw bad("pseudonyme invalide");
  const out = { type: "Feature", geometry: { type: "Point", coordinates: [lon, lat] }, properties: {
    schema: "ba-roadbook-report/1", id: /^[\w-]{6,60}$/.test(String(p.id || "")) ? String(p.id) : rid(), roadbook: { publisher: pub, title, key: rbKey(pub, title), ref: str(rb.ref, 80) },
    kind, duration, note, photos: 0, reportedAt: new Date(t).toISOString(),
    source: { app: str(p.source && p.source.app, 40) || "inconnue" }, author } };
  return out;
}
const repOut = (r) => { const f = JSON.parse(r.json); f.properties.id = r.id; f.properties.confirms = r.confirms; f.properties.denies = r.denies; return f; };

// --- demandes d'aide ---
const blur = (lat, lon) => {
  const d = CFG.blurDeg, dl = d / Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  return [(Math.floor(lat / d) + 0.5) * d, (Math.floor(lon / dl) + 0.5) * dl].map((x) => +x.toFixed(4)); // centre de la case : jamais la position exacte
};
function needHelp() { if (!CFG.helpEnabled) throw new Err(503, "demandes d'aide fermées (HELP_ENABLED=0)"); }
const helpOut = (h) => ({ type: "Feature", geometry: { type: "Point", coordinates: [h.blon, h.blat] }, properties: {
  ...JSON.parse(h.json), id: h.id, status: h.status, expiresAt: new Date(h.expires).toISOString() } });

// --- notifications push ---
const KIND_L = { fr: ["Chemin fermé","Pont détruit","Passage bloqué","Gué impraticable","Piste dégradée","Barrière privée","Interdiction légale","Autre changement"], en: ["Closed path","Bridge destroyed","Blocked","Ford impassable","Degraded track","Private barrier","Legal ban","Other change"] };
const NEED_L = { fr: { breakdown: "Panne mécanique", stuck: "Ensablé / enlisé", tyre: "Pneu", fuel: "Carburant", tool_part: "Outil ou pièce", advice: "Conseil", other: "Autre besoin" }, en: { breakdown: "Breakdown", stuck: "Stuck", tyre: "Tyre", fuel: "Fuel", tool_part: "Tool or part", advice: "Advice", other: "Other need" } };
const pushDay = new Map();
function pushOk(ep) { const k = sha(ep), d = salt(), v = pushDay.get(k); if (!v || v.d !== d) { pushDay.set(k, { d, n: 1 }); return true; } if (v.n >= CFG.pushPerDay) return false; v.n++; return true; }
function notify(match, build, device) {            // envoi en arrière-plan : ne ralentit jamais la réponse
  setImmediate(async () => {
    try {
      for (const sub of db.prepare("SELECT * FROM push_subs").all()) {
        if ((device && sub.device === device) || !match(sub) || !pushOk(sub.endpoint)) continue;
        const st = await PUSH.send(sub, build(sub.lang === "en" ? "en" : "fr"), VAPID, CFG.vapidSubject);
        if (st === 404 || st === 410) db.prepare("DELETE FROM push_subs WHERE endpoint=?").run(sub.endpoint);
      }
    } catch (e) { console.error("push", e.message); }
  });
}
const jlist = (s) => { try { const a = JSON.parse(s || "[]"); return Array.isArray(a) ? a : []; } catch { return []; } };
const dev = (req) => String(req.headers["x-device"] || "").slice(0, 40);

const routes = [];
const R = (m, re, fn) => routes.push([m, re, fn]);
const admin = (req) => { if (!CFG.admin || req.headers.authorization !== "Bearer " + CFG.admin) throw new Err(401, "non autorisé"); };
const tokOk = (h, req) => { const t = String(req.headers["x-token"] || ""); return t && sha(t) === h.token; };

R("GET", /^\/health$/, async () => [200, { ok: true, help: CFG.helpEnabled }]);

/* --- niveaux de danger d'incendie : relayés depuis les bulletins officiels (voir API_SIGNALEMENTS.md) ---
   level commun : 0 faible, 1 modéré, 2 élevé, 3 très élevé ou extrême ; label = libellé officiel d'origine. */
const FIRE_DEST = ["FR", "ES", "PT", "SAR", "GR", "CRE"];
R("GET", /^\/fire\/level$/, async (req, res, m, q) => {
  const dest = String(q.get("dest") || "").toUpperCase();
  if (dest && !FIRE_DEST.includes(dest)) throw new Err(400, "destination inconnue");
  const today = new Date().toISOString().slice(0, 10), t = now();
  const rows = (dest ? db.prepare("SELECT * FROM fire_levels WHERE dest=? AND valid_for>=? AND updated>? ORDER BY dest,zone,valid_for") .all(dest, today, t - 72 * 36e5)
    : db.prepare("SELECT * FROM fire_levels WHERE valid_for>=? AND updated>? ORDER BY dest,zone,valid_for").all(today, t - 72 * 36e5));
  return [200, { items: rows.map((r) => ({ dest: r.dest, zone: r.zone, level: r.level, label: r.label, validFor: r.valid_for, issuedAt: new Date(r.issued).toISOString(), source: r.source, url: r.url })) }];
});
R("POST", /^\/admin\/fire$/, async (req) => { admin(req);
  const b = await readBody(req), list = Array.isArray(b) ? b : [b];
  if (!list.length || list.length > 200) throw new Err(400, "1 à 200 lignes");
  const ins = db.prepare("INSERT OR REPLACE INTO fire_levels(dest,zone,level,label,valid_for,issued,source,url,updated) VALUES(?,?,?,?,?,?,?,?,?)");
  let n = 0;
  for (const x of list) {
    const dest = String(x.dest || "").toUpperCase(), zone = String(x.zone || "*").slice(0, 80), lv = x.level;
    if (!FIRE_DEST.includes(dest)) throw new Err(400, "destination inconnue : " + dest);
    if (!Number.isInteger(lv) || lv < 0 || lv > 3) throw new Err(400, "level 0 à 3");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(x.validFor || ""))) throw new Err(400, "validFor AAAA-MM-JJ");
    const src = String(x.source || "").slice(0, 120); if (!src) throw new Err(400, "source obligatoire");
    const url = String(x.url || "").slice(0, 300); if (url && !/^https:\/\//.test(url)) throw new Err(400, "url https");
    ins.run(dest, zone, lv, String(x.label || "").slice(0, 60), x.validFor, x.issuedAt ? Date.parse(x.issuedAt) || now() : now(), src, url, now()); n++;
  }
  return [200, { ok: true, saved: n }];
});

R("POST", /^\/reports$/, async (req, res, m, q, ip) => {
  if (limited(ip)) throw new Err(429, "trop de requêtes");
  const f = checkReport(await readBody(req));
  const t = now(), ex = f.properties.duration === "temporary" ? t + CFG.tempReportDays * 864e5 : null;
  const id = f.properties.id; f.properties.id = id;   // l'identifiant de l'émetteur rend le renvoi sans risque (pas de doublon)
  const r = db.prepare("INSERT OR IGNORE INTO reports(id,rbkey,json,created,expires) VALUES(?,?,?,?,?)").run(id, f.properties.roadbook.key, JSON.stringify(f), t, ex);
  if (r.changes) {
    const key = f.properties.roadbook.key, ki = KINDS.indexOf(f.properties.kind), title = f.properties.roadbook.title;
    notify((sub) => jlist(sub.rb).includes(key), (l) => ({ t: l === "en" ? "Report on a road-book you follow" : "Signalement sur un road-book suivi", b: KIND_L[l][ki < 0 ? 7 : ki] + " · " + title.slice(0, 80), k: "rb", tag: "rb-" + key }), dev(req));
  }
  return [r.changes ? 201 : 200, { id }];
});
R("GET", /^\/reports$/, async (req, res, m, q) => {
  const keys = String(q.get("rb") || "").split(",").map((s) => s.trim()).filter(Boolean).slice(0, 30);
  if (!keys.length) throw bad("paramètre rb manquant");
  const since = +q.get("since") || 0, t = now();
  const rows = db.prepare(`SELECT * FROM reports WHERE rbkey IN (${keys.map(() => "?").join(",")}) AND hidden=0 AND created>? AND (expires IS NULL OR expires>?) ORDER BY created DESC LIMIT 200`).all(...keys, since, t);
  return [200, { type: "FeatureCollection", features: rows.map(repOut) }];
});
R("POST", /^\/reports\/([\w-]+)\/vote$/, async (req, res, m, q, ip) => {
  if (limited(ip)) throw new Err(429, "trop de requêtes");
  const v = (await readBody(req)).v;
  if (v !== "confirm" && v !== "gone") throw bad("v = confirm | gone");
  const r = db.prepare("SELECT * FROM reports WHERE id=?").get(m[1]); if (!r) throw new Err(404, "inconnu");
  try { db.prepare("INSERT INTO votes VALUES(?,?)").run(r.id, voterOf(ip)); } catch { throw new Err(409, "déjà voté"); }
  const col = v === "confirm" ? "confirms" : "denies";
  db.prepare(`UPDATE reports SET ${col}=${col}+1 WHERE id=?`).run(r.id);
  const u = db.prepare("SELECT confirms,denies FROM reports WHERE id=?").get(r.id);
  const hide = u.denies >= CFG.hideAfterDenies && u.denies > u.confirms ? 1 : 0;
  if (hide) db.prepare("UPDATE reports SET hidden=1 WHERE id=?").run(r.id);
  return [200, { confirms: u.confirms, denies: u.denies, hidden: !!hide }];
});

// --- demandes d'aide ---
R("POST", /^\/help$/, async (req, res, m, q, ip) => {
  needHelp(); if (limited(ip)) throw new Err(429, "trop de requêtes");
  const f = await readBody(req), p = f.properties || {}, g = f.geometry || {};
  if (!String(p.schema || "").startsWith("ba-help-request/") || g.type !== "Point" || !Array.isArray(g.coordinates)) throw bad("ba-help-request/1 attendu");
  const lon = num(g.coordinates[0]), lat = num(g.coordinates[1]); if (!okLL(lat, lon)) throw bad("position invalide");
  if (p.severity && p.severity !== "nonvital") throw bad("severity doit être nonvital : en cas de danger vital, appeler le 112 ou déclencher la balise");
  const note = str(p.note, 300); if (CONTACT.test(note)) throw bad("la note ne doit contenir ni e-mail, ni téléphone, ni lien");
  const author = p.author ? str(String(p.author), 40) : null; if (author && CONTACT.test(author)) throw bad("pseudonyme invalide");
  const country = str(p.region && p.region.country, 2).toUpperCase(); if (!/^[A-Z]{2}$/.test(country)) throw bad("pays (code à 2 lettres) requis");
  const area = str(p.region && p.region.area, 60), need = NEEDS.includes(p.need) ? p.need : "other";
  const t = now(), hours = Math.min(CFG.helpHours, Math.max(1, ((Date.parse(p.expiresAt) || t + CFG.helpHours * 36e5) - t) / 36e5));
  const [blat, blon] = blur(lat, lon), id = rid(), token = crypto.randomBytes(18).toString("base64url");
  const pub = { schema: "ba-help-request/1", need, severity: "nonvital", note, region: { country, area }, createdAt: new Date(t).toISOString(),
    source: { app: str(p.source && p.source.app, 40) || "inconnue" }, author };
  db.prepare("INSERT INTO help(id,country,area,blat,blon,xlat,xlon,json,created,expires,token) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
    .run(id, country, area, blat, blon, lat, lon, JSON.stringify(pub), t, t + hours * 36e5, sha(token));
  notify((sub) => jlist(sub.regions).some((g) => g.country === country && (!g.area || !area || g.area === area)), (l) => ({ t: l === "en" ? "Help request in your area" : "Demande d’aide dans votre zone", b: NEED_L[l][need] + (area ? " · " + area : ""), k: "xh", tag: "xh-" + id }), dev(req));
  return [201, { id, token }];
});
R("GET", /^\/help$/, async (req, res, m, q) => {
  needHelp();
  const c = str(q.get("country") || "", 2).toUpperCase(), area = str(q.get("area") || "", 60), since = +q.get("since") || 0;
  if (!c) throw bad("country requis");
  const rows = db.prepare("SELECT * FROM help WHERE country=? AND status!='closed' AND hidden=0 AND expires>? AND created>? ORDER BY created DESC LIMIT 100").all(c, now(), since);
  const sel = area ? rows.filter((h) => !h.area || h.area === area) : rows;
  return [200, { type: "FeatureCollection", features: sel.map(helpOut) }];
});
R("POST", /^\/help\/([\w-]+)\/replies$/, async (req, res, m, q, ip) => {
  needHelp(); if (limited(ip)) throw new Err(429, "trop de requêtes");
  const h = db.prepare("SELECT * FROM help WHERE id=? AND status!='closed' AND expires>?").get(m[1], now()); if (!h) throw new Err(404, "demande introuvable ou close");
  const b = await readBody(req), msg = str(b.message, 300), pseudo = str(b.pseudo, 40) || "voyageur";
  if (!msg) throw bad("message manquant"); if (CONTACT.test(msg) || CONTACT.test(pseudo)) throw bad("ni e-mail, ni téléphone, ni lien");
  const id = rid(), rtoken = crypto.randomBytes(18).toString("base64url");
  db.prepare("INSERT INTO replies(id,hid,pseudo,msg,created,rtoken) VALUES(?,?,?,?,?,?)").run(id, h.id, pseudo, msg, now(), sha(rtoken));
  db.prepare("UPDATE help SET status='answered' WHERE id=? AND status='open'").run(h.id);
  return [201, { id, token: rtoken }];
});
R("GET", /^\/help\/([\w-]+)\/replies$/, async (req, res, m) => {
  needHelp(); const h = db.prepare("SELECT * FROM help WHERE id=?").get(m[1]); if (!h) throw new Err(404, "inconnu");
  if (!tokOk(h, req)) throw new Err(401, "jeton de l'auteur requis");
  const rows = db.prepare("SELECT id,pseudo,msg,created,shared FROM replies WHERE hid=? ORDER BY created").all(h.id);
  return [200, { replies: rows.map((r) => ({ ...r, created: new Date(r.created).toISOString(), shared: !!r.shared })) }];
});
R("POST", /^\/help\/([\w-]+)\/share$/, async (req, res, m) => {   // l'auteur autorise UN répondant à voir sa position exacte
  needHelp(); const h = db.prepare("SELECT * FROM help WHERE id=?").get(m[1]); if (!h) throw new Err(404, "inconnu");
  if (!tokOk(h, req)) throw new Err(401, "jeton de l'auteur requis");
  const r = db.prepare("UPDATE replies SET shared=1 WHERE id=? AND hid=?").run(String((await readBody(req)).reply || ""), h.id);
  if (!r.changes) throw new Err(404, "réponse inconnue"); return [200, { ok: true }];
});
R("GET", /^\/help\/([\w-]+)\/location$/, async (req, res, m, q) => {
  needHelp(); const h = db.prepare("SELECT * FROM help WHERE id=? AND status!='closed' AND expires>?").get(m[1], now()); if (!h) throw new Err(404, "introuvable");
  const r = db.prepare("SELECT * FROM replies WHERE id=? AND hid=?").get(String(q.get("reply") || ""), h.id);
  if (!r || sha(String(req.headers["x-token"] || "")) !== r.rtoken) throw new Err(401, "jeton de répondant requis");
  if (!r.shared) throw new Err(403, "l'auteur n'a pas encore autorisé le partage de sa position");
  return [200, { coordinates: [h.xlon, h.xlat] }];
});
R("POST", /^\/help\/([\w-]+)\/close$/, async (req, res, m) => {
  needHelp(); const h = db.prepare("SELECT * FROM help WHERE id=?").get(m[1]); if (!h) throw new Err(404, "inconnu");
  if (!tokOk(h, req)) throw new Err(401, "jeton de l'auteur requis");
  db.prepare("UPDATE help SET status='closed', closed=? WHERE id=?").run(now(), h.id); return [200, { ok: true }];
});
R("POST", /^\/help\/([\w-]+)\/report$/, async (req, res, m, q, ip) => {
  needHelp(); if (limited(ip)) throw new Err(429, "trop de requêtes");
  const h = db.prepare("SELECT id FROM help WHERE id=?").get(m[1]); if (!h) throw new Err(404, "inconnu");
  try { db.prepare("INSERT INTO abuse VALUES(?,?,?)").run(h.id, voterOf(ip), now()); } catch { throw new Err(409, "déjà signalé"); }
  const n = db.prepare("SELECT COUNT(*) c FROM abuse WHERE hid=?").get(h.id).c;
  if (n >= 2) db.prepare("UPDATE help SET hidden=1 WHERE id=?").run(h.id);   // masquée en attendant la modération
  return [200, { reports: n }];
});
R("POST", /^\/travellers$/, async (req, res, m, q, ip) => {
  needHelp(); if (limited(ip)) throw new Err(429, "trop de requêtes");
  const b = await readBody(req), c = str(b.country, 2).toUpperCase(), t = now();
  const from = Date.parse(b.from) || t, to = Date.parse(b.to) || t + 7 * 864e5;
  if (!/^[A-Z]{2}$/.test(c)) throw bad("pays requis"); if (to < from || to - t > 120 * 864e5) throw bad("dates invalides (120 jours maximum)");
  const id = rid(); db.prepare("INSERT INTO travellers VALUES(?,?,?,?,?)").run(id, c, str(b.area, 60), from, to); return [201, { id }];
});
R("GET", /^\/travellers\/count$/, async (req, res, m, q) => {     // densité affichée à l'utilisateur
  needHelp(); const c = str(q.get("country") || "", 2).toUpperCase(), area = str(q.get("area") || "", 60), t = now();
  const n = db.prepare("SELECT COUNT(*) c FROM travellers WHERE country=? AND (?='' OR area=? OR area='') AND fromt<=? AND tot>=?").get(c, area, area, t, t).c;
  return [200, { count: n }];
});

// --- abonnements aux notifications ---
R("GET", /^\/push\/key$/, async () => [200, { key: PUSH.b64u(VAPID.pub) }]);
R("POST", /^\/push\/subscribe$/, async (req, res, m, q, ip) => {
  if (limited(ip)) throw new Err(429, "trop de requêtes");
  const b = await readBody(req), sb = b.subscription || {}, ep = String(sb.endpoint || ""), k = sb.keys || {};
  let u; try { u = new URL(ep); } catch { throw bad("endpoint invalide"); }
  if (ep.length > 600 || (!CFG.pushAnyHost && (u.protocol !== "https:" || !PUSH_HOSTS.test(u.hostname)))) throw bad("service de notifications non accepté");
  if (!/^[\w-]{80,100}$/.test(String(k.p256dh || "")) || !/^[\w-]{16,30}$/.test(String(k.auth || ""))) throw bad("clés invalides");
  const rb = jlist(JSON.stringify(b.rb)).filter((x) => typeof x === "string").map((x) => x.slice(0, 120)).slice(0, 30);
  const regions = (Array.isArray(b.regions) ? b.regions : []).slice(0, 5).map((g) => ({ country: str(g && g.country, 2).toUpperCase(), area: str(g && g.area, 60) })).filter((g) => /^[A-Z]{2}$/.test(g.country));
  db.prepare("INSERT INTO push_subs VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET p256dh=excluded.p256dh, auth=excluded.auth, device=excluded.device, lang=excluded.lang, rb=excluded.rb, regions=excluded.regions")
    .run(ep, k.p256dh, k.auth, str(b.device, 40), b.lang === "en" ? "en" : "fr", JSON.stringify(rb), JSON.stringify(regions), now());
  return [200, { ok: true, rb: rb.length, regions: regions.length }];
});
R("POST", /^\/push\/unsubscribe$/, async (req) => { const ep = String((await readBody(req)).endpoint || ""); db.prepare("DELETE FROM push_subs WHERE endpoint=?").run(ep); return [200, { ok: true }]; });

// --- administration (jeton Bearer) ---
R("GET", /^\/admin\/queue$/, async (req) => { admin(req);
  return [200, { reports: db.prepare("SELECT id,rbkey,confirms,denies,hidden,json FROM reports WHERE hidden=1 OR denies>0 ORDER BY created DESC LIMIT 100").all(),
    help: CFG.helpEnabled ? db.prepare("SELECT id,country,area,hidden,json FROM help WHERE hidden=1 ORDER BY created DESC LIMIT 100").all() : [] }]; });
R("POST", /^\/admin\/(reports|help)\/([\w-]+)\/(hide|show|delete)$/, async (req, res, m) => { admin(req);
  const tbl = m[1], id = m[2], a = m[3];
  const r = a === "delete" ? db.prepare(`DELETE FROM ${tbl} WHERE id=?`).run(id) : db.prepare(`UPDATE ${tbl} SET hidden=? WHERE id=?`).run(a === "hide" ? 1 : 0, id);
  if (!r.changes) throw new Err(404, "inconnu"); return [200, { ok: true }]; });

// --- ménage : expiration, anonymisation, conservation ---
function purge() {
  const t = now();
  db.prepare("DELETE FROM reports WHERE (expires IS NOT NULL AND expires<?) OR created<?").run(t, t - CFG.reportKeepDays * 864e5);
  db.prepare("DELETE FROM votes WHERE rid NOT IN (SELECT id FROM reports)").run();
  const old = db.prepare("SELECT id FROM help WHERE expires<? OR (closed IS NOT NULL AND closed<?)").all(t - CFG.helpKeepHoursAfterClose * 36e5, t - CFG.helpKeepHoursAfterClose * 36e5);
  for (const h of old) { db.prepare("DELETE FROM replies WHERE hid=?").run(h.id); db.prepare("DELETE FROM abuse WHERE hid=?").run(h.id); db.prepare("DELETE FROM help WHERE id=?").run(h.id); }
  db.prepare("DELETE FROM travellers WHERE tot<?").run(t);
  for (const [k, a] of bucket) if (!a.some((x) => t - x < 3600e3)) bucket.delete(k);
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === "OPTIONS") { res.writeHead(204, { "access-control-allow-origin": CFG.origin, "access-control-allow-headers": "content-type, authorization, x-token, x-device", "access-control-allow-methods": "GET,POST,OPTIONS" }); return res.end(); }
    const u = new URL(req.url, "http://x"), ip = String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").split(",")[0].trim();
    for (const [meth, re, fn] of routes) {
      const m = req.method === meth && u.pathname.match(re);
      if (m) { const [code, body] = await fn(req, res, m, u.searchParams, ip); return send(res, code, body); }
    }
    send(res, 404, { error: "route inconnue" });
  } catch (e) {
    if (e instanceof Err) return send(res, e.code, { error: e.message });
    console.error(e); send(res, 500, { error: "erreur serveur" });
  }
});
server.on("close", () => clearInterval(timer));
const timer = setInterval(purge, 10 * 60e3); timer.unref();
purge();
module.exports = { server, CFG, purge, db };
if (require.main === module) server.listen(CFG.port, process.env.IP || process.env.HOST || undefined, () => console.log(`Barouders serveur sur :${CFG.port} (aide ${CFG.helpEnabled ? "ouverte" : "fermée"})`));
