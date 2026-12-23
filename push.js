"use strict";
/* Web Push sans dépendance : clés VAPID (RFC 8292) et chiffrement des messages (RFC 8291, aes128gcm). */
const crypto = require("node:crypto"), fs = require("node:fs");
const b64u = (b) => Buffer.from(b).toString("base64url");
const unb = (s) => Buffer.from(String(s), "base64url");
const hk = (ikm, salt, info, n) => Buffer.from(crypto.hkdfSync("sha256", ikm, salt, info, n));

function loadVapid(file) {
  if (process.env.VAPID_PRIVATE && process.env.VAPID_PUBLIC) return { priv: unb(process.env.VAPID_PRIVATE), pub: unb(process.env.VAPID_PUBLIC) };
  try { const j = JSON.parse(fs.readFileSync(file, "utf8")); return { priv: unb(j.priv), pub: unb(j.pub) }; } catch { /* première exécution */ }
  const e = crypto.createECDH("prime256v1"); e.generateKeys();
  const k = { priv: e.getPrivateKey(), pub: e.getPublicKey() };
  fs.writeFileSync(file, JSON.stringify({ priv: b64u(k.priv), pub: b64u(k.pub) }), { mode: 0o600 });
  return k;
}
const jwkOf = (v) => ({ kty: "EC", crv: "P-256", x: b64u(v.pub.subarray(1, 33)), y: b64u(v.pub.subarray(33, 65)), d: b64u(v.priv) });

function vapidHeader(endpoint, v, subject) {
  const h = b64u(JSON.stringify({ typ: "JWT", alg: "ES256" }));
  const c = b64u(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject }));
  const sig = crypto.sign("sha256", Buffer.from(h + "." + c), { key: crypto.createPrivateKey({ key: jwkOf(v), format: "jwk" }), dsaEncoding: "ieee-p1363" });
  return `vapid t=${h}.${c}.${b64u(sig)}, k=${b64u(v.pub)}`;
}

/* Chiffre `payload` pour un abonnement (uaPub = clé p256dh, auth = secret d'authentification). opt.asPriv / opt.salt : tests. */
function encrypt(payload, uaPub, auth, opt = {}) {
  if (payload.length > 3500) throw new Error("charge trop grande");
  const e = crypto.createECDH("prime256v1");
  if (opt.asPriv) e.setPrivateKey(opt.asPriv); else e.generateKeys();
  const asPub = e.getPublicKey(), secret = e.computeSecret(uaPub), salt = opt.salt || crypto.randomBytes(16);
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), uaPub, asPub]);
  const ikm = hk(secret, auth, keyInfo, 32);
  const cek = hk(ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16);
  const nonce = hk(ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12);
  const c = crypto.createCipheriv("aes-128-gcm", cek, nonce);
  const ct = Buffer.concat([c.update(Buffer.concat([payload, Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const head = Buffer.alloc(21); salt.copy(head, 0); head.writeUInt32BE(4096, 16); head[20] = 65;
  return { body: Buffer.concat([head, asPub, ct]), ikm, cek, nonce };
}

/* Déchiffrement côté navigateur : sert aux essais. */
function decrypt(body, uaPriv, auth) {
  const salt = body.subarray(0, 16), idlen = body[20], asPub = body.subarray(21, 21 + idlen), ct = body.subarray(21 + idlen);
  const e = crypto.createECDH("prime256v1"); e.setPrivateKey(uaPriv);
  const uaPub = e.getPublicKey(), secret = e.computeSecret(asPub);
  const ikm = hk(secret, auth, Buffer.concat([Buffer.from("WebPush: info\0"), uaPub, asPub]), 32);
  const cek = hk(ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16), nonce = hk(ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12);
  const d = crypto.createDecipheriv("aes-128-gcm", cek, nonce); d.setAuthTag(ct.subarray(ct.length - 16));
  const pt = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  let i = pt.length - 1; while (i >= 0 && pt[i] === 0) i--;
  return pt.subarray(0, i);          // retire le délimiteur 0x02 et le bourrage
}

/* Envoie un message. Renvoie le code HTTP du service de notifications (0 = injoignable). */
async function send(sub, obj, v, subject, opt = {}) {
  try {
    const { body } = encrypt(Buffer.from(JSON.stringify(obj)), unb(sub.p256dh), unb(sub.auth));
    const c = new AbortController(), t = setTimeout(() => c.abort(), 10000);
    const r = await fetch(sub.endpoint, { method: "POST", signal: c.signal, body, headers: { "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream",
      TTL: String(opt.ttl || 86400), Urgency: opt.urgency || "normal", Authorization: vapidHeader(sub.endpoint, v, subject) } });
    clearTimeout(t); return r.status;
  } catch { return 0; }
}
module.exports = { loadVapid, vapidHeader, encrypt, decrypt, send, b64u, unb, jwkOf };
