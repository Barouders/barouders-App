/* Barouders & Co – lecture de captures d'écran (OCR sur l'appareil) et tri des noms de lieux.
   Partie « tri » : fonctions pures, testables sous Node (module.exports). Partie « lecture » : Tesseract.js
   chargé à la demande depuis un CDN (première utilisation seulement), tout se passe sur l'appareil. */
(function (root) {
  "use strict";
  var CON = ["de", "del", "la", "las", "los", "el", "da", "do", "dos", "das", "du", "des", "di", "y", "e", "et", "le", "les", "a", "d'", "l'", "en"];
  var KW = ("castillo castell castelo castel cascada cascade termas thermes playa plage praia area aire camper camping ermita monasterio monastere mosteiro " +
    "iglesia eglise igreja catedral cathedrale puente pont ponte cueva grotte gruta lago lac ibon mirador belvedere parque parc canon cañon garganta gargantas gorges " +
    "col puerto pico pic sierra valle vallee refugio refuge santuario sanctuaire fuente fontaine castle waterfall beach bridge pueblo villa estacion gare station " +
    "palacio palais torre tour cabo cap isla ile embalse barrage pantano laguna salto cala calanque abbaye abadia monestir poble ruta sendero camino cueva chateau " +
    "hospederia balneario piscina pozas poza cala faro phare mina museo musee").split(" ");
  var JUNK = /(voir la traduction|ver traducci|suivre|enregistr|ajouter un commentaire|j'aime|me gusta|likes?|reels|ami\(e\)s|abonn|partager|commentaire|^plus$|sponsoris|publicit|see translation|follow)/i;

  function norm(s) { return String(s).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase(); }
  function isKw(t) { return KW.indexOf(norm(t).replace(/[^a-z]/g, "")) >= 0; }
  function isCon(t) { return CON.indexOf(t.toLowerCase()) >= 0; }
  function isCap(t) { return /^[A-ZÀ-ÖØ-Þ]/.test(t) && /[A-Za-zÀ-ÿ]/.test(t); }
  function letters(s) { var a = (s.match(/[A-Za-zÀ-ÿñÑ]/g) || []).length; return s.length ? a / s.length : 0; }
  function clean(l) {
    return l.replace(/\s*(\.{2,}|…)\s*plus\s*$/i, "").replace(/[“”"«»]/g, "").replace(/[|_~*#•·]+/g, " ").replace(/[\u2600-\u27BF\u{1F000}-\u{1FFFF}\uFE0F]/gu, " ").replace(/\s+/g, " ").trim();
  }
  function tidy(name) {
    var t = name.replace(/(^|\s)À(?=\s)/g, "$1A").replace(/\s*(\.{2,}|…)\s*$/, "").replace(/^[\s\-–:,.]+|[\s\-–:,.!?;]+$/g, "").replace(/\s+/g, " ");
    var w = t.split(" "), up = t === t.toUpperCase() && /[A-Z]/.test(t);
    return w.map(function (x, i) {
      if (up || /^[a-zà-ÿ]/.test(x) === false && x.length > 1 && x === x.toUpperCase()) {
        x = x.toLowerCase();
        if (i > 0 && isCon(x)) return x;
        return x.charAt(0).toUpperCase() + x.slice(1);
      }
      return x;
    }).join(" ");
  }
  function plausible(l) {
    if (l.length < 4 || l.length > 90) return false;
    if (letters(l) < 0.62) return false;
    if (JUNK.test(l)) return false;
    var tk = l.split(" ").filter(Boolean);
    if (!tk.some(function (x) { return x.replace(/[^A-Za-zÀ-ÿ]/g, "").length >= 3; })) return false;
    var one = tk.filter(function (x) { return x.length <= 1; }).length;
    return one / tk.length <= 0.4;
  }
  function stripLead(s) {
    return s.replace(/^(junto a la|junto al|junto a|cerca de la|cerca del|cerca de|près de la|près du|près de|pres de|al lado de|a lado de)\s+/i, "").replace(/^\d{1,2}\s*[.)\-]\s*/, "");
  }
  function scrub(name) {
    var tk = name.split(" ").filter(function (x) {
      if (/^[-–]$/.test(x) || /^\d+$/.test(x) || isCon(x)) return true;
      var l = x.replace(/[.,;:!?]+$/, "");
      return /^[A-Za-zÀ-ÿ'’\-]+$/.test(l) && l.replace(/[^A-Za-zÀ-ÿ]/g, "").length >= 3;
    });
    while (tk.length && (/^[-–]$/.test(tk[tk.length - 1]) || isCon(tk[tk.length - 1]))) tk.pop();
    while (tk.length > 1 && (/^[-–]$/.test(tk[0]) || isCon(tk[0]) && !isCap(tk[0]) && tk[0].length <= 2)) tk.shift();
    return tk.join(" ");
  }
  function good(name) {
    var t = name.split(" ").filter(Boolean);
    if (!t.length || name.length < 4) return false;
    if (t.length > 8) return false;
    var caps = t.filter(function (x) { return isCap(x) || isCon(x) || /^[-–]$/.test(x) || /^\d+$/.test(x); }).length;
    return caps / t.length >= 0.75 && isCap(t[0]);
  }
  /* mots d'un lieu autour d'un mot-clé (« Castillo Templario de Xivert », « Área Camper Ordesa - Broto ») */
  function kwRuns(line) {
    var tk = line.split(" "), out = [];
    for (var i = 0; i < tk.length; i++) {
      var t = tk[i].replace(/[.,;!?]+$/, "");
      if (!isKw(t) || !isCap(t)) continue;
      var s = i, e = i, k;
      for (k = i - 1; k >= 0 && i - k <= 3; k--) { if (/[:;.!?]$/.test(tk[k])) break; if (isCap(tk[k]) && !isKw(tk[k]) && tk[k].length >= 3) s = k; else break; }
      for (k = i + 1; k < tk.length && k - i <= 7; k++) {
        var x = tk[k], y = x.replace(/[.,;!?]+$/, "");
        if (isCap(y) || /^\d+$/.test(y)) { e = k; if (/[.,;!?]$/.test(x)) break; continue; }
        if ((isCon(y) || /^[-–]$/.test(y)) && k + 1 < tk.length && (isCap(tk[k + 1]) || isCap(tk[k + 1].replace(/^[-–]/, "")))) { continue; }
        break;
      }
      var run = tk.slice(s, e + 1).join(" ");
      if (e > s || s < i) out.push(run);
      i = e;
    }
    return out;
  }
  function sameSite(a, b) {
    function tok(x) { return norm(x).split(/[^a-z0-9]+/).filter(function (w) { return w.length >= 5 && KW.indexOf(w) < 0 && !isCon(w); }); }
    var A = tok(a), B = tok(b);
    return A.some(function (w) { return B.indexOf(w) >= 0; });
  }
  /* texts = { full, bottom, overlay } (texte brut de chaque lecture) ; retourne [{n, src, w}] classés */
  function parse(texts, opt) {
    var cand = [];
    function add(n, src, w) {
      n = scrub(tidy(stripLead(n)));
      if (!good(n)) return;
      for (var i = 0; i < cand.length; i++) {
        if (norm(cand[i].n) === norm(n) || sameSite(cand[i].n, n)) { if (w > cand[i].w) { cand[i].w = w; cand[i].src = src; } if (n.length > cand[i].n.length) cand[i].n = n; return; }
      }
      cand.push({ n: n, src: src, w: w, cc: guessCc(n) });
    }
    ["full", "bottom", "overlay", "overlay2"].forEach(function (p0) {
      var p = p0 === "overlay2" ? "overlay" : p0;
      var raw = String((texts && texts[p0]) || "").split("\n").map(clean);
      var lines = raw.filter(plausible);
      lines.forEach(function (l, idx) {
        var m = l.match(/^(\d{1,2})\s*[.,)\-:]\s*(.+)$/);
        if (m) add(m[2], "num", 9);
        kwRuns(l).forEach(function (r) { add(r, p === "overlay" ? "video" : "legende", 6); });
        var nx = lines[idx + 1];
        if (nx && !/[.!?]$/.test(l)) kwRuns(l + " " + nx).forEach(function (r) { add(r, "legende", 5); });
        if (p === "overlay") {
          var st = stripLead(l);
          var tk = st.split(" ").filter(Boolean);
          var caps = tk.length && tk.every(function (x) { return x === x.toUpperCase() || isCap(x) || isCon(x); });
          if (caps && tk.length >= 1 && tk.length <= 7 && tk.join("").replace(/[^A-Za-zÀ-ÿ]/g, "").length >= 6 &&
              tk.some(function (x) { return x.replace(/[^A-Za-zÀ-ÿ]/g, "").length >= 5; }) && !/^\d/.test(st)) add(st, "video", 7);
        }
      });
    });
    cand.sort(function (a, b) { return b.w - a.w; });
    return cand.slice(0, (opt && opt.max) || 12);
  }
  /* variantes de recherche : nom complet, puis fins de nom (« ascada del sorrosal » → « sorrosal ») */
  function queries(name) {
    var tk = name.split(" ").filter(function (x) { return x && !/^[-–]$/.test(x); }), q = [name], k;
    function push(x) { if (x && q.map(norm).indexOf(norm(x)) < 0) q.push(x); }
    function proper(x) { var c = x.replace(/[^A-Za-zÀ-ÿ]/g, ""); return c.length >= 5 && !isKw(x) && !isCon(x); }
    var first = tk[0] || "", last = tk[tk.length - 1] || "";
    if (tk.length > 2 && tk.length <= 4 && isKw(first) && last !== first && !isCon(last)) push(first + " de " + last);   /* « Castillo Templario de Xivert » → « Castillo de Xivert » */
    if (tk.length > 1 && proper(first)) push(first);                                                                     /* « Canfranc Estacion » → « Canfranc » */
    if (tk.length > 1 && proper(last)) push(last);                                                                       /* « Cascada Sorrosal » → « Sorrosal » */
    for (k = 1; k < tk.length; k++) {
      var tail = tk.slice(k).join(" ");
      if (tail.length >= 8 && !isCon(tk[k]) && !(tk.length - k === 1 && isKw(tk[k]))) push(tail);
    }
    return q.slice(0, 4);
  }
  var ES = /\b(castillo|castell|cascada|ermita|playa|sierra|ibon|catedral|iglesia|monasterio|puente|mirador|embalse|pantano|hospederia|area|estacion|estaci[oó]n|poblado|pueblo)\b|[ñ¿¡]/i;
  var PT = /\b(termas|praia|castelo|ponte|igreja|mosteiro|miradouro|barragem|serra)\b|[ãõç]/i;
  var FR = /\b(ch[aâ]teau|chapelle|cascade|plage|aire|gorges|lac|grotte|abbaye|pont|thermes|calanque|phare|refuge)\b/i;
  function guessCc(name) { var n = String(name); if (PT.test(n) && !/\btermas\b/i.test(n)) return "pt,es"; if (/\btermas\b/i.test(n)) return "pt,es"; if (ES.test(n)) return "es"; if (FR.test(n)) return "fr"; return ""; }
  /* mots « distinctifs » d'un nom (ni mot-clé, ni liaison) : ce sont eux qu'un résultat doit contenir */
  function distinct(name) { return norm(name).split(/[^a-z0-9]+/).filter(function (w) { return w.length >= 4 && KW.indexOf(w) < 0 && CON.indexOf(w) < 0; }); }
  var api = { distinct: distinct, guessCc: guessCc, parse: parse, queries: queries, tidy: tidy, norm: norm, sameSite: sameSite, _kwRuns: kwRuns };

  /* ---------- lecture de l'image (navigateur seulement) ---------- */
  var worker = null, loading = null;
  function loadScript(u) {
    return new Promise(function (ok, ko) { var s = document.createElement("script"); s.src = u; s.onload = ok; s.onerror = function () { ko(new Error("script")); }; document.head.appendChild(s); });
  }
  api.load = function (onStatus) {
    if (worker) return Promise.resolve(worker);
    if (loading) return loading;
    loading = (async function () {
      if (!root.Tesseract) await loadScript("https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js");
      worker = await root.Tesseract.createWorker(["fra", "spa", "eng"], 1, {
        logger: function (m) { if (onStatus && m && m.status) onStatus(m.status, m.progress || 0); }
      });
      return worker;
    })().catch(function (e) { loading = null; worker = null; throw e; });
    return loading;
  };
  function toCanvas(img, sx, sy, sw, sh, W) {
    var H = Math.round(sh * (W / sw)), c = document.createElement("canvas"); c.width = W; c.height = H;
    var x = c.getContext("2d", { willReadFrequently: true }); x.imageSmoothingQuality = "high"; x.drawImage(img, sx, sy, sw, sh, 0, 0, W, H);
    return c;
  }
  function gray(c, mode) {
    var x = c.getContext("2d", { willReadFrequently: true }), d = x.getImageData(0, 0, c.width, c.height), p = d.data, n = p.length / 4, i, s = 0, g = new Uint8Array(n);
    for (i = 0; i < n; i++) { g[i] = (p[i * 4] * 0.299 + p[i * 4 + 1] * 0.587 + p[i * 4 + 2] * 0.114) | 0; s += g[i]; }
    var dark = s / n < 110;
    for (i = 0; i < n; i++) {
      var v = g[i];
      if (mode === "light") v = v > 225 ? 0 : 255;
      else if (mode === "light2") v = v > 240 ? 0 : 255;          /* texte clair incrusté sur une photo → noir sur blanc */
      else if (dark) v = 255 - v;
      p[i * 4] = p[i * 4 + 1] = p[i * 4 + 2] = v; p[i * 4 + 3] = 255;
    }
    x.putImageData(d, 0, 0); return c;
  }
  /* file : fichier image. Retourne { full, bottom, overlay } */
  api.read = async function (file, onStatus) {
    var w = await api.load(onStatus), url = URL.createObjectURL(file), img = new Image();
    await new Promise(function (ok, ko) { img.onload = ok; img.onerror = function () { ko(new Error("image")); }; img.src = url; });
    var W0 = img.naturalWidth, H0 = img.naturalHeight, W = Math.min(1600, Math.max(1000, W0)), out = {};
    var P = [["full", 0, 0, W0, H0, "dark", "6"], ["bottom", 0, Math.round(H0 * 0.76), W0, H0 - Math.round(H0 * 0.76), "dark", "6"],
             ["overlay", 0, Math.round(H0 * 0.18), W0, Math.round(H0 * 0.62), "light", "11"],
             ["overlay2", 0, Math.round(H0 * 0.18), W0, Math.round(H0 * 0.62), "light2", "11"]];
    for (var i = 0; i < P.length; i++) {
      var q = P[i];
      if (onStatus) onStatus("lecture " + (i + 1) + "/4", i / 4);
      await w.setParameters({ tessedit_pageseg_mode: q[6] });
      var r = await w.recognize(gray(toCanvas(img, q[1], q[2], q[3], q[4], W), q[5]));
      out[q[0]] = r && r.data ? r.data.text : "";
    }
    URL.revokeObjectURL(url);
    return out;
  };
  root.BAOcr = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
