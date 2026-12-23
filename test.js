"use strict";
/* Essai de bout en bout : démarre le serveur sur un port libre avec une base temporaire. */
const os = require("node:os"), path = require("node:path"), fs = require("node:fs"), assert = require("node:assert/strict");
const http = require("node:http"), crypto = require("node:crypto"), P = require("./push.js");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bar-"));
process.env.DB_PATH = path.join(dir, "t.db"); process.env.HELP_ENABLED = "1"; process.env.ADMIN_TOKEN = "adm"; process.env.POSTS_PER_HOUR = "40"; process.env.PUSH_ALLOW_ANY = "1"; process.env.VAPID_FILE = path.join(dir, "vapid.json");
const { server, CFG, purge, db } = require("./server.js");

let base, n = 0;
const call = async (m, p, body, h = {}, ip = "9.9.9.9") => {
  const r = await fetch(base + p, { method: m, headers: { "content-type": "application/json", "x-forwarded-for": ip, ...h }, body: body ? JSON.stringify(body) : undefined });
  return { s: r.status, j: await r.json().catch(() => ({})) };
};
const ok = (c, msg) => { assert.ok(c, msg); n++; console.log("  ok  " + msg); };
const rep = (o = {}) => ({ type: "Feature", geometry: { type: "Point", coordinates: [0.62, 40.72] }, properties: { schema: "ba-roadbook-report/1",
  roadbook: { publisher: "Vibraction", title: "RB20 – Delta de l'Ebre-Valence", key: "evil|key", ref: "Étape 3" }, kind: "bridge_destroyed", duration: "temporary",
  note: "Pont emporté par la crue", source: { app: "Barouders & Co" }, author: null, ...o } });
const help = (o = {}) => ({ type: "Feature", geometry: { type: "Point", coordinates: [-5.8, 31.2] }, properties: { schema: "ba-help-request/1", need: "breakdown",
  severity: "nonvital", note: "Panne de courroie, besoin d'une pièce", region: { country: "MA", area: "Drâa-Tafilalet" }, source: { app: "Barouders & Co" }, author: "Karim", ...o } });
const km = (a, b) => Math.hypot((a[0] - b[0]) * 111 * Math.cos((a[1] * Math.PI) / 180), (a[1] - b[1]) * 111);

(async () => {
  await new Promise((r) => server.listen(0, r)); base = "http://127.0.0.1:" + server.address().port;
  let r;
  console.log("Signalements de road-book");
  r = await call("GET", "/health"); ok(r.s === 200 && r.j.ok, "santé");
  r = await call("POST", "/reports", rep()); ok(r.s === 201 && r.j.id, "signalement valide accepté");
  r = await call("POST", "/reports", rep({ id: "1766000000000" })); const again = await call("POST", "/reports", rep({ id: "1766000000000" })); ok(r.s === 201 && again.s === 200 && again.j.id === "1766000000000", "renvoi du même signalement : pas de doublon");
  r = await call("GET", "/reports?rb=vibraction|rb20"); ok(r.s === 200 && r.j.features.length === 2, "lecture par clé de road-book");
  ok(r.j.features[0].properties.roadbook.key === "vibraction|rb20", "la clé est recalculée, celle de l'émetteur est ignorée");
  r = await call("GET", "/reports?rb=autre|rb1"); ok(r.j.features.length === 0, "autre road-book : rien");
  r = await call("POST", "/reports", rep({ note: "Appelez-moi au 06 12 34 56 78" })); ok(r.s === 400, "téléphone refusé dans la note");
  r = await call("POST", "/reports", rep({ note: "écrire à moi@exemple.fr" })); ok(r.s === 400, "e-mail refusé dans la note");
  r = await call("POST", "/reports", rep({ schema: "autre/1" })); ok(r.s === 400, "schéma inconnu refusé");
  r = await call("POST", "/reports", { ...rep(), geometry: { type: "Point", coordinates: [999, 0] } }); ok(r.s === 400, "position invalide refusée");
  r = await call("POST", "/reports", { x: "y".repeat(10000) }); ok(r.s === 413, "corps trop gros refusé (413)");
  const id = (await call("POST", "/reports", rep({ roadbook: { publisher: "Vibraction", title: "RB7 Maroc" } }), undefined, {}, "1.1.1.1")).j.id;
  r = await call("POST", `/reports/${id}/vote`, { v: "confirm" }, {}, "2.2.2.1"); ok(r.s === 200 && r.j.confirms === 1, "confirmation comptée");
  r = await call("POST", `/reports/${id}/vote`, { v: "confirm" }, {}, "2.2.2.1"); ok(r.s === 409, "double vote refusé");
  for (const i of [2, 3, 4]) r = await call("POST", `/reports/${id}/vote`, { v: "gone" }, {}, "2.2.2." + i);
  ok(r.j.hidden === true, "masqué après 3 « disparu » (plus que de confirmations)");
  r = await call("GET", "/reports?rb=vibraction|rb7"); ok(r.j.features.length === 0, "un signalement masqué n'est plus diffusé");

  console.log("Limitation de débit");
  let last; for (let i = 0; i < 45; i++) last = await call("POST", "/reports", rep(), undefined, "7.7.7.7");
  ok(last.s === 429, "429 au-delà de la limite horaire");

  console.log("Demandes d'aide");
  r = await call("POST", "/help", help({ severity: "vital" })); ok(r.s === 400, "danger vital refusé (renvoi vers 112 / balise)");
  r = await call("POST", "/help", help({ note: "mon numéro +212 600 123 456" })); ok(r.s === 400, "numéro refusé");
  const h = await call("POST", "/help", help(), undefined, "3.3.3.3"); ok(h.s === 201 && h.j.token, "demande acceptée, jeton rendu à l'auteur");
  r = await call("GET", "/help?country=MA"); const f = r.j.features[0];
  ok(r.j.features.length === 1, "demande visible dans la région");
  const d = km(f.geometry.coordinates, [-5.8, 31.2]);
  ok(d < 3 && (f.geometry.coordinates[0] !== -5.8 || f.geometry.coordinates[1] !== 31.2), `position floutée (écart ${d.toFixed(1)} km)`);
  ok(!JSON.stringify(r.j).includes("31.2") || f.geometry.coordinates[1] !== 31.2, "position exacte absente de la réponse publique");
  r = await call("GET", "/help?country=FR"); ok(r.j.features.length === 0, "autre pays : rien");
  const a = await call("POST", `/help/${h.j.id}/replies`, { message: "J'ai une courroie, je suis à 20 km", pseudo: "Léa" }, {}, "4.4.4.4"); ok(a.s === 201, "un voyageur répond");
  r = await call("POST", `/help/${h.j.id}/replies`, { message: "appelle 0612345678" }, {}, "4.4.4.5"); ok(r.s === 400, "numéro refusé dans une réponse");
  r = await call("GET", `/help/${h.j.id}/replies`); ok(r.s === 401, "réponses : jeton de l'auteur requis");
  r = await call("GET", `/help/${h.j.id}/replies`, undefined, { "x-token": h.j.token }); ok(r.s === 200 && r.j.replies.length === 1, "l'auteur lit les réponses");
  r = await call("GET", `/help/${h.j.id}/location?reply=${a.j.id}`, undefined, { "x-token": a.j.token }); ok(r.s === 403, "position exacte refusée avant accord de l'auteur");
  r = await call("POST", `/help/${h.j.id}/share`, { reply: a.j.id }, { "x-token": "faux" }); ok(r.s === 401, "partage : jeton de l'auteur requis");
  r = await call("POST", `/help/${h.j.id}/share`, { reply: a.j.id }, { "x-token": h.j.token }); ok(r.s === 200, "l'auteur autorise ce répondant");
  r = await call("GET", `/help/${h.j.id}/location?reply=${a.j.id}`, undefined, { "x-token": "faux" }); ok(r.s === 401, "mauvais jeton de répondant refusé");
  r = await call("GET", `/help/${h.j.id}/location?reply=${a.j.id}`, undefined, { "x-token": a.j.token }); ok(r.s === 200 && r.j.coordinates[1] === 31.2, "le répondant autorisé reçoit la position exacte");
  r = await call("POST", `/help/${h.j.id}/close`, {}, { "x-token": "faux" }); ok(r.s === 401, "clôture : jeton requis");
  r = await call("POST", `/help/${h.j.id}/close`, {}, { "x-token": h.j.token }); ok(r.s === 200, "l'auteur clôt la demande");
  r = await call("GET", "/help?country=MA"); ok(r.j.features.length === 0, "demande close : plus diffusée");
  const h2 = await call("POST", "/help", help({ note: "Fausse demande publicitaire" }), undefined, "5.5.5.5");
  await call("POST", `/help/${h2.j.id}/report`, {}, {}, "6.6.6.1"); r = await call("POST", `/help/${h2.j.id}/report`, {}, {}, "6.6.6.2");
  ok(r.j.reports === 2, "signalements d'abus comptés");
  r = await call("GET", "/help?country=MA"); ok(r.j.features.length === 0, "masquée après 2 signalements, en attendant la modération");
  r = await call("POST", "/travellers", { country: "ma", area: "Drâa-Tafilalet", from: new Date().toISOString(), to: new Date(Date.now() + 5 * 864e5).toISOString() }); ok(r.s === 201, "voyageur déclaré dans une région");
  r = await call("GET", "/travellers/count?country=MA"); ok(r.j.count === 1, "densité de voyageurs déclarés");
  r = await call("POST", "/travellers", { country: "MA", to: new Date(Date.now() + 400 * 864e5).toISOString() }); ok(r.s === 400, "déclaration trop longue refusée");

  console.log("Administration");
  r = await call("GET", "/admin/queue"); ok(r.s === 401, "file de modération fermée sans jeton");
  r = await call("GET", "/admin/queue", undefined, { authorization: "Bearer adm" }); ok(r.s === 200 && r.j.help.length === 1 && r.j.reports.length >= 1, "file de modération");
  r = await call("POST", `/admin/help/${h2.j.id}/delete`, {}, { authorization: "Bearer adm" }); ok(r.s === 200, "suppression par l'administrateur");
  r = await call("POST", `/admin/reports/${id}/show`, {}, { authorization: "Bearer adm" }); ok(r.s === 200, "rétablissement d'un signalement masqué");

  console.log("Notifications push");
  const got = []; const fake = http.createServer((q, s) => { const c = []; q.on("data", (d) => c.push(d)); q.on("end", () => { got.push({ url: q.url, h: q.headers, body: Buffer.concat(c) }); s.writeHead(q.url.includes("gone") ? 410 : 201); s.end(); }); });
  await new Promise((r) => fake.listen(0, r)); const fb = "http://127.0.0.1:" + fake.address().port;
  const mkUa = () => { const e = crypto.createECDH("prime256v1"); e.generateKeys(); return { pub: e.getPublicKey(), priv: e.getPrivateKey(), auth: crypto.randomBytes(16) }; };
  const subBody = (ua, ep, extra) => ({ subscription: { endpoint: fb + ep, keys: { p256dh: P.b64u(ua.pub), auth: P.b64u(ua.auth) } }, lang: "fr", ...extra });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  r = await call("GET", "/push/key"); ok(r.s === 200 && P.unb(r.j.key).length === 65, "clé publique VAPID fournie (65 octets)");
  const A = mkUa(), B = mkUa(), C = mkUa(), D = mkUa();
  r = await call("POST", "/push/subscribe", subBody(A, "/a", { rb: ["vibraction|rb20"], device: "devA" })); ok(r.s === 200 && r.j.rb === 1, "abonnement à un road-book");
  r = await call("POST", "/push/subscribe", subBody(B, "/b", { regions: [{ country: "ma", area: "" }], device: "devB" })); ok(r.s === 200 && r.j.regions === 1, "abonnement à une région");
  r = await call("POST", "/push/subscribe", subBody(C, "/gone", { rb: ["vibraction|rb20"], device: "devC" })); ok(r.s === 200, "troisième abonné (adresse qui répondra 410)");
  r = await call("POST", "/push/subscribe", subBody(D, "/d", { rb: ["vibraction|rb20"], device: "devD" })); ok(r.s === 200, "quatrième abonné, même appareil que l'auteur");
  CFG.pushAnyHost = false; r = await call("POST", "/push/subscribe", subBody(A, "/a", {})); ok(r.s === 400, "hôte de notifications inconnu refusé (protection contre les envois vers n'importe où)"); CFG.pushAnyHost = true;
  r = await call("POST", "/push/subscribe", { subscription: { endpoint: fb + "/x", keys: { p256dh: "abc", auth: "def" } } }); ok(r.s === 400, "clés invalides refusées");
  await call("POST", "/reports", rep({ id: "pushrep0001" }), { "x-device": "devD" }); await wait(500);
  const toA = got.find((g) => g.url === "/a"), toB = got.find((g) => g.url === "/b"), toD = got.find((g) => g.url === "/d");
  ok(!!toA && !toB, "le suiveur du road-book est prévenu, l'abonné d'une région ne l'est pas");
  ok(!toD, "l'appareil qui a envoyé le signalement n'est pas prévenu lui-même");
  const pl = JSON.parse(P.decrypt(toA.body, A.priv, A.auth).toString("utf8"));
  ok(pl.k === "rb" && /Pont détruit/.test(pl.b) && /RB20/.test(pl.b), "le message chiffré se déchiffre : " + pl.b);
  ok(/^vapid t=/.test(toA.h.authorization) && toA.h["content-encoding"] === "aes128gcm" && toA.h.ttl, "en-têtes VAPID, aes128gcm et TTL présents");
  ok(!!got.find((g) => g.url === "/gone"), "l'abonné à l'adresse morte a été tenté");
  await wait(200); r = db.prepare("SELECT COUNT(*) c FROM push_subs WHERE endpoint LIKE '%/gone'").get(); ok(r.c === 0, "abonnement supprimé après réponse 410");
  got.length = 0;
  await call("POST", "/help", help({ region: { country: "MA", area: "Drâa-Tafilalet" } }), { "x-device": "devX" }, "5.6.7.8"); await wait(500);
  const hB = got.find((g) => g.url === "/b"); ok(!!hB && !got.find((g) => g.url === "/a"), "demande d'aide : seuls les voyageurs déclarés dans la région sont prévenus");
  const hp = JSON.parse(P.decrypt(hB.body, B.priv, B.auth).toString("utf8")); ok(hp.k === "xh" && /Panne mécanique/.test(hp.b) && !/courroie/i.test(hp.b), "l'alerte ne contient pas le texte libre de la demande : " + hp.b);
  got.length = 0; await call("POST", "/help", help({ region: { country: "FR", area: "" } }), {}, "5.6.7.9"); await wait(400); ok(got.length === 0, "autre pays : aucune notification");
  CFG.pushPerDay = 1; got.length = 0;
  await call("POST", "/reports", rep({ id: "pushrep0002" }), {}, "5.6.7.10"); await wait(400);
  ok(got.filter((g) => g.url === "/a").length === 0, "plafond quotidien respecté (déjà atteint pour cet appareil)");
  r = await call("POST", "/push/unsubscribe", { endpoint: fb + "/a" }); ok(r.s === 200 && db.prepare("SELECT COUNT(*) c FROM push_subs WHERE endpoint=?").get(fb + "/a").c === 0, "désabonnement");
  fake.close();

  console.log("Conservation");
  db.prepare("UPDATE help SET closed=1 WHERE id=?").run(h.j.id); purge();
  ok(db.prepare("SELECT COUNT(*) c FROM help WHERE id=?").get(h.j.id).c === 0 && db.prepare("SELECT COUNT(*) c FROM replies WHERE hid=?").get(h.j.id).c === 0, "demande close + échanges supprimés après le délai");
  db.prepare("UPDATE reports SET created=1").run(); purge();
  ok(db.prepare("SELECT COUNT(*) c FROM reports").get().c === 0, "signalements au-delà de la durée de conservation supprimés");
  CFG.helpEnabled = false; r = await call("GET", "/help?country=MA"); ok(r.s === 503, "demandes d'aide fermables par configuration");
  r = await call("GET", "/inconnu"); ok(r.s === 404, "route inconnue : 404");

  console.log(`\n${n} vérifications réussies`);
  server.close(); fs.rmSync(dir, { recursive: true, force: true });
})().catch((e) => { console.error("ÉCHEC :", e.message); process.exit(1); });
