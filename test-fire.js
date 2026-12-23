/* Test des niveaux de danger d'incendie : node --no-warnings test-fire.js (démarre son propre serveur) */
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const P = 8795, DB = "/tmp/fire-test.db"; try { fs.unlinkSync(DB); } catch {}
const srv = spawn(process.execPath, ["--no-warnings", __dirname + "/server.js"], { env: { ...process.env, PORT: P, DB_PATH: DB, ADMIN_TOKEN: "tok", HELP_ENABLED: "1" }, stdio: "ignore" });
const U = "http://localhost:" + P; let bad = 0;
const ok = (n, c) => { console.log((c ? "OK   " : "FAIL ") + n); if (!c) bad++; };
const J = async (m, p, b, h = {}) => { const r = await fetch(U + p, { method: m, headers: { "content-type": "application/json", ...h }, body: b ? JSON.stringify(b) : undefined }); return { s: r.status, j: await r.json().catch(() => ({})) }; };
(async () => {
  for (let i = 0; i < 30; i++) { try { await fetch(U + "/health"); break; } catch { await new Promise((r) => setTimeout(r, 200)); } }
  const today = new Date().toISOString().slice(0, 10), past = "2020-01-01";
  let r = await J("GET", "/fire/level?dest=FR"); ok("lecture publique vide au départ", r.s === 200 && r.j.items.length === 0);
  r = await J("POST", "/admin/fire", { dest: "FR", zone: "Hérault", level: 2, validFor: today, source: "Météo-France" }); ok("écriture refusée sans jeton", r.s === 401);
  const H = { authorization: "Bearer tok" };
  r = await J("POST", "/admin/fire", [{ dest: "FR", zone: "Hérault", level: 2, label: "Orange", validFor: today, source: "Météo-France · Météo des forêts", url: "https://meteofrance.com/meteo-des-forets" }, { dest: "FR", zone: "Gard", level: 3, validFor: today, source: "Météo-France" }, { dest: "FR", zone: "Var", level: 1, validFor: past, source: "Météo-France" }], H);
  ok("écriture avec jeton", r.s === 200 && r.j.saved === 3);
  r = await J("GET", "/fire/level?dest=FR"); ok("lecture : 2 lignes valides (la date passée est exclue)", r.s === 200 && r.j.items.length === 2);
  ok("niveau, libellé, source, lien", r.j.items.some((x) => x.zone === "Hérault" && x.level === 2 && x.label === "Orange" && /meteofrance/.test(x.url)));
  r = await J("GET", "/fire/level?dest=ES"); ok("autre destination vide", r.j.items.length === 0);
  r = await J("GET", "/fire/level?dest=XX"); ok("destination inconnue refusée", r.s === 400);
  r = await J("POST", "/admin/fire", { dest: "FR", zone: "Gard", level: 7, validFor: today, source: "x" }, H); ok("niveau hors 0-3 refusé", r.s === 400);
  r = await J("POST", "/admin/fire", { dest: "FR", zone: "Gard", level: 1, validFor: today }, H); ok("source obligatoire", r.s === 400);
  r = await J("POST", "/admin/fire", { dest: "FR", zone: "Gard", level: 1, validFor: today, source: "x", url: "http://pas-https" }, H); ok("lien non https refusé", r.s === 400);
  r = await J("POST", "/admin/fire", { dest: "CRE", zone: "Héraklion", level: 3, label: "Catégorie 4", validFor: today, source: "Protection civile hellénique" }, H);
  r = await J("GET", "/fire/level"); ok("lecture de toutes les destinations", r.j.items.length === 3);
  r = await J("POST", "/admin/fire", { dest: "FR", zone: "Hérault", level: 0, label: "Vert", validFor: today, source: "Météo-France" }, H);
  r = await J("GET", "/fire/level?dest=FR"); ok("remplacement d'un niveau (même zone et date)", r.j.items.find((x) => x.zone === "Hérault").level === 0);
  srv.kill(); process.exit(bad ? 1 : 0);
})().catch((e) => { console.error(e); srv.kill(); process.exit(1); });
