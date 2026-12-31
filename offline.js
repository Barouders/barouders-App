/* Barouders & Co – couche hors-ligne
   IndexedDB : réponses HTTP (météo…), points d'intérêt, incendies, alertes, zones téléchargées
   Cache Storage ("ba-tiles-v1") : tuiles de carte des zones téléchargées
   API publique : window.BAOff                                                           */
(function () {
  "use strict";
  var CFG = self.BA_CFG || {};
  var DB_NAME = "ba-offline", DB_VER = 1, TILE_CACHE = "ba-tiles-v1";

  /* ---------- IndexedDB (promesses minimales) ---------- */
  var dbp = null;
  function db() {
    if (dbp) return dbp;
    dbp = new Promise(function (res, rej) {
      var r = indexedDB.open(DB_NAME, DB_VER);
      r.onupgradeneeded = function () {
        var d = r.result;
        d.createObjectStore("http", { keyPath: "url" });
        d.createObjectStore("poi", { keyPath: "id" }).createIndex("type", "type");
        d.createObjectStore("fires", { keyPath: "id" });
        d.createObjectStore("alerts", { keyPath: "id" });
        d.createObjectStore("areas", { keyPath: "id" });
      };
      r.onsuccess = function () { res(r.result); };
      r.onerror = function () { dbp = null; rej(r.error); };
    });
    return dbp;
  }
  function rq(r) { return new Promise(function (res, rej) { r.onsuccess = function () { res(r.result); }; r.onerror = function () { rej(r.error); }; }); }
  function st(store, mode) { return db().then(function (d) { return d.transaction(store, mode || "readonly").objectStore(store); }); }
  function get(store, key) { return st(store).then(function (s) { return rq(s.get(key)); }); }
  function getAll(store) { return st(store).then(function (s) { return rq(s.getAll()); }); }
  function put(store, v) { return st(store, "readwrite").then(function (s) { return rq(s.put(v)); }); }
  function del(store, key) { return st(store, "readwrite").then(function (s) { return rq(s.delete(key)); }); }
  function clear(store) { return st(store, "readwrite").then(function (s) { return rq(s.clear()); }); }
  function bulkPut(store, arr) {
    if (!arr.length) return Promise.resolve(0);
    return db().then(function (d) {
      return new Promise(function (res, rej) {
        var t = d.transaction(store, "readwrite"), s = t.objectStore(store);
        arr.forEach(function (v) { s.put(v); });
        t.oncomplete = function () { res(arr.length); };
        t.onerror = t.onabort = function () { rej(t.error); };
      });
    });
  }

  /* ---------- Géométrie ---------- */
  function hav(la1, lo1, la2, lo2) {
    var R = 6371, x = (la2 - la1) * Math.PI / 180, y = (lo2 - lo1) * Math.PI / 180;
    var h = Math.sin(x / 2) * Math.sin(x / 2) + Math.cos(la1 * Math.PI / 180) * Math.cos(la2 * Math.PI / 180) * Math.sin(y / 2) * Math.sin(y / 2);
    return 2 * R * Math.asin(Math.sqrt(h));
  }
  function bboxOfTrack(tr, padKm) {
    var s = 90, n = -90, w = 180, e = -180;
    tr.forEach(function (p) { s = Math.min(s, p[0]); n = Math.max(n, p[0]); w = Math.min(w, p[1]); e = Math.max(e, p[1]); });
    var dLa = (padKm || 0) / 111, dLo = (padKm || 0) / (111 * Math.max(0.2, Math.cos((s + n) / 2 * Math.PI / 180)));
    return { s: s - dLa, n: n + dLa, w: w - dLo, e: e + dLo };
  }
  function bboxAround(lat, lon, km) {
    var dLa = km / 111, dLo = km / (111 * Math.max(0.2, Math.cos(lat * Math.PI / 180)));
    return { s: lat - dLa, n: lat + dLa, w: lon - dLo, e: lon + dLo };
  }
  function simplify(tr, max) {
    if (tr.length <= max) return tr;
    var out = [], k = (tr.length - 1) / (max - 1);
    for (var i = 0; i < max; i++) out.push(tr[Math.round(i * k)]);
    return out;
  }

  /* ---------- Tuiles ---------- */
  function fx(lon, z) { return (lon + 180) / 360 * Math.pow(2, z); }
  function fy(lat, z) { var r = lat * Math.PI / 180; return (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * Math.pow(2, z); }
  function tilesForBBox(b, z) {
    var n = Math.pow(2, z), out = [];
    var x0 = Math.max(0, Math.floor(fx(b.w, z))), x1 = Math.min(n - 1, Math.floor(fx(b.e, z)));
    var y0 = Math.max(0, Math.floor(fy(Math.min(b.n, 85.05), z))), y1 = Math.min(n - 1, Math.floor(fy(Math.max(b.s, -85.05), z)));
    for (var x = x0; x <= x1; x++) for (var y = y0; y <= y1; y++) out.push({ z: z, x: x, y: y });
    return out;
  }
  function tilesForTrack(tr, z, buf) {
    var n = Math.pow(2, z), seen = {}, out = [];
    function add(x, y) {
      for (var dx = -buf; dx <= buf; dx++) for (var dy = -buf; dy <= buf; dy++) {
        var xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= n || yy >= n) continue;
        var k = xx + "/" + yy;
        if (!seen[k]) { seen[k] = 1; out.push({ z: z, x: xx, y: yy }); }
      }
    }
    for (var i = 0; i < tr.length; i++) {
      var ax = fx(tr[i][1], z), ay = fy(tr[i][0], z);
      if (i === 0) add(Math.floor(ax), Math.floor(ay));
      if (i > 0) {
        var px = fx(tr[i - 1][1], z), py = fy(tr[i - 1][0], z);
        var steps = Math.max(1, Math.ceil(Math.max(Math.abs(ax - px), Math.abs(ay - py)) / 0.5));
        for (var s = 1; s <= steps; s++) add(Math.floor(px + (ax - px) * s / steps), Math.floor(py + (ay - py) * s / steps));
      }
    }
    return out;
  }
  function tileUrl(t) {
    return CFG.tileUrl.replace("{z}", t.z).replace("{x}", t.x).replace("{y}", t.y).replace("{s}", "a").replace("{r}", "");
  }
  /* Choisit le zoom max pour rester sous maxTiles ; renvoie {tiles, zmax, count, mb} */
  function plan(opt) {
    var zmin = CFG.zoomMin || 5, zmax = CFG.zoomMax || 13, cap = CFG.maxTiles || 2500, res = null;
    var track = opt.track ? simplify(opt.track, 600) : null;
    for (var zm = zmax; zm >= zmin; zm--) {
      var list = [];
      for (var z = zmin; z <= zm; z++) {
        var buf = z >= 11 ? 2 : z >= 8 ? 1 : 0;
        list = list.concat(track ? tilesForTrack(track, z, buf) : tilesForBBox(opt.bounds, z));
      }
      res = { tiles: list, zmax: zm, count: list.length, mb: Math.round(list.length * 0.018 * 10) / 10 };
      if (list.length <= cap) break;
    }
    return res;
  }
  function fetchTiles(list, onP, signal) {
    return caches.open(TILE_CACHE).then(function (cache) {
      var q = list.slice(), done = 0, fail = 0, stored = [];
      function worker() {
        if (!q.length || (signal && signal.aborted)) return Promise.resolve();
        var t = q.shift(), u = tileUrl(t);
        return cache.match(u).then(function (hit) {
          if (hit) return true;
          return fetch(u, { mode: "cors", credentials: "omit" }).then(function (r) {
            if (!r.ok || r.headers.get("X-BA-Offline")) throw 0;
            return cache.put(u, r).then(function () { return true; });
          });
        }).then(function (ok) { if (ok) stored.push(u); }, function () { fail++; })
          .then(function () { done++; if (onP) onP(done / list.length); return worker(); });
      }
      var ws = []; for (var i = 0; i < (CFG.concurrency || 4); i++) ws.push(worker());
      return Promise.all(ws).then(function () { return { done: done, fail: fail, urls: stored }; });
    });
  }

  /* ---------- Overpass : points d'eau, stations, pharmacies… ---------- */
  var SEL = {
    water: ['node["amenity"="drinking_water"]', 'node["amenity"="water_point"]', 'node["man_made"="water_tap"]["drinking_water"!="no"]'],
    fuel: ['node["amenity"="fuel"]', 'way["amenity"="fuel"]'],
    pharmacy: ['node["amenity"="pharmacy"]'],
    hospital: ['node["amenity"="hospital"]', 'way["amenity"="hospital"]', 'relation["amenity"="hospital"]'],
    garage: ['node["shop"="car_repair"]', 'way["shop"="car_repair"]'],
    tyres: ['node["shop"="tyres"]', 'way["shop"="tyres"]'],
    /* catégories ajoutées pour le Tableau de bord : demandées une par une, jamais dans les téléchargements de zone */
    camp: ['node["tourism"="camp_site"]', 'way["tourism"="camp_site"]', 'relation["tourism"="camp_site"]'],
    rv: ['node["tourism"="caravan_site"]', 'way["tourism"="caravan_site"]', 'relation["tourism"="caravan_site"]'],
    police: ['node["amenity"="police"]', 'way["amenity"="police"]', 'relation["amenity"="police"]'],
    fire: ['node["amenity"="fire_station"]', 'way["amenity"="fire_station"]', 'relation["amenity"="fire_station"]']
  };
  var BASE_TYPES = ["water", "fuel", "pharmacy", "hospital", "garage", "tyres"];
  function typeOf(tags) {
    if (tags.amenity === "drinking_water" || tags.amenity === "water_point" || tags.man_made === "water_tap") return "water";
    if (tags.amenity === "fuel") return "fuel";
    if (tags.amenity === "pharmacy") return "pharmacy";
    if (tags.amenity === "hospital") return "hospital";
    if (tags.shop === "car_repair") return "garage";
    if (tags.shop === "tyres") return "tyres";
    if (tags.tourism === "camp_site") return "camp";
    if (tags.tourism === "caravan_site") return "rv";
    if (tags.amenity === "police") return "police";
    if (tags.amenity === "fire_station") return "fire";
    return "other";
  }
  function ovUrls() { return [CFG.overpassUrl].concat(CFG.overpassMirrors || []).filter(Boolean); }
  /* Une requête Overpass, avec délai maximal ; l'erreur porte un « status » lisible : 429, 504…, "delai", "reseau" ou "stop". */
  function ovPost(q, url, sig) {
    var ctl = typeof AbortController !== "undefined" ? new AbortController() : null, stopped = false;
    var tm = setTimeout(function () { if (ctl) ctl.abort(); }, 75000);
    if (sig) sig.addEventListener("abort", function () { stopped = true; if (ctl) ctl.abort(); });
    function fail(st) { var e = new Error("Overpass " + st); e.status = st; return e; }
    return fetch(url, { method: "POST", body: "data=" + encodeURIComponent(q), headers: { "Content-Type": "application/x-www-form-urlencoded" }, signal: ctl ? ctl.signal : undefined })
      .then(function (r) { clearTimeout(tm); if (!r.ok) throw fail(r.status); return r.json(); },
        function (e) { clearTimeout(tm); throw fail(stopped ? "stop" : (e && e.name === "AbortError" ? "delai" : "reseau")); })
      .then(function (j) { if (j && j.remark && /timed out|out of memory|too busy/i.test(j.remark)) throw fail("delai"); return j; });
  }
  function overpass(filter, only, url, sig) {
    var types = only && only.length ? only : (CFG.poiTypes || BASE_TYPES), parts = [];
    types.forEach(function (t) { (SEL[t] || []).forEach(function (s) { parts.push(s + filter + ";"); }); });
    var q = "[out:json][timeout:90];(" + parts.join("") + ");out center tags;";
    return ovPost(q, url || CFG.overpassUrl, sig)
      .then(function (j) {
        return (j.elements || []).map(function (el) {
          var tg = el.tags || {}, la = el.lat != null ? el.lat : el.center && el.center.lat, lo = el.lon != null ? el.lon : el.center && el.center.lon;
          if (la == null || lo == null) return null;
          return { id: el.type + "/" + el.id, type: typeOf(tg), lat: la, lon: lo, name: tg.name || tg.brand || tg.operator || "",
            info: { brand: tg.brand, emergency: tg.emergency, hours: tg.opening_hours, phone: tg.phone || tg["contact:phone"], diesel: tg["fuel:diesel"], potable: tg.drinking_water, access: tg.access } };
        }).filter(Boolean);
      });
  }
  function fetchPOI(opt, onP) {
    var chunks = [];
    if (opt.track) {
      var pts = simplify(opt.track, 90), r = Math.round((CFG.corridorKm || 8) * 1000);
      for (var i = 0; i < pts.length; i += 30) {
        var seg = pts.slice(i, i + 31).map(function (p) { return p[0].toFixed(4) + "," + p[1].toFixed(4); }).join(",");
        chunks.push("(around:" + r + "," + seg + ")");
      }
    } else {
      var b = opt.bounds, W = 1.0;
      for (var la = b.s; la < b.n; la += W) for (var lo = b.w; lo < b.e; lo += W)
        chunks.push("(" + [la, lo, Math.min(la + W, b.n), Math.min(lo + W, b.e)].map(function (v) { return v.toFixed(4); }).join(",") + ")");
      chunks = chunks.slice(0, 12);
    }
    var all = {}, k = 0;
    return chunks.reduce(function (p, f) {
      return p.then(function () { return overpass(f).then(function (a) { a.forEach(function (x) { all[x.id] = x; }); }); })
        .catch(function () { /* un couloir en échec n'arrête pas le reste */ })
        .then(function () { k++; if (onP) onP(k / chunks.length); });
    }, Promise.resolve()).then(function () { return Object.keys(all).map(function (id) { return all[id]; }); });
  }


  /* ---------- Services le long d'une trace, sans cartes (essai road-book) ----------
     Tronçons d'environ 30 km, interrogés l'un après l'autre (usage raisonnable du serveur public),
     une nouvelle tentative par tronçon, résultats enregistrés dans IndexedDB ("Autour de moi" les retrouve hors-ligne). */
  function poiAlong(track, opt) {
    opt = opt || {};
    var km = opt.km || 10, r = Math.round(km * 1000), types = opt.types, pts = [track[0]], acc = 0, last = track[0];
    track.forEach(function (p) { acc += hav(last[0], last[1], p[0], p[1]); last = p; if (acc >= 2.5) { pts.push(p); acc = 0; } });
    if (pts[pts.length - 1] !== track[track.length - 1]) pts.push(track[track.length - 1]);
    var chunks = [];
    for (var i = 0; i < pts.length - 1; i += 12) {
      var seg = pts.slice(i, i + 13).map(function (p) { return p[0].toFixed(4) + "," + p[1].toFixed(4); }).join(",");
      chunks.push("(around:" + r + "," + seg + ")");
    }
    var all = {}, k = 0, fail = 0, reasons = {}, urls = ovUrls(), cur = 0, backs = [8000, 20000, 45000], consec = 0,
      wait = function (ms) { return new Promise(function (res) { setTimeout(res, ms); }); },
      stopped = function () { return !!(opt.signal && opt.signal.aborted); };
    function attempt(f, n) {
      var start = cur, idx = (start + n) % urls.length;
      return overpass(f, types, urls[idx], opt.signal).then(function (a) { cur = idx; return a; }, function (e) {
        var st = String(e && e.status || "autre");
        if (st === "stop" || stopped()) throw e;
        reasons[st] = (reasons[st] || 0) + 1;
        if (n + 1 >= urls.length + backs.length) throw e;
        /* un autre serveur est disponible : on y passe tout de suite ; sinon attentes de plus en plus longues */
        var w = n < urls.length - 1 ? 800 : backs[n - (urls.length - 1)];
        if (st === "429" && n >= urls.length - 1) w = Math.max(w, 15000);
        return wait(w).then(function () { return stopped() ? Promise.reject(e) : attempt(f, n + 1); });
      });
    }
    return chunks.reduce(function (p, f) {
      return p.then(function () {
        if (stopped()) return;
        if (navigator.onLine === false) { fail++; reasons.reseau = (reasons.reseau || 0) + 1; return; }
        if (consec >= 3) { fail++; return; } /* coupe-circuit : 3 tronçons de suite en échec complet, on n'insiste pas */
        return attempt(f, 0).then(function (a) { consec = 0; a.forEach(function (x) { all[x.id] = x; }); }, function (e) { if (!stopped()) { fail++; consec++; } })
          .then(function () { return wait(1500); });
      }).then(function () { k++; if (opt.onProgress) opt.onProgress(k / chunks.length); });
    }, Promise.resolve()).then(function () {
      var items = Object.keys(all).map(function (id) { return all[id]; });
      return bulkPut("poi", items).catch(function () {}).then(function () { return { items: items, fail: fail, total: chunks.length, reasons: reasons }; });
    });
  }

  /* ---------- Incendies (NASA FIRMS, via proxy en production) ---------- */
  function fetchFires(b) {
    if (!CFG.firmsKey && !CFG.firmsProxy) return Promise.resolve({ items: [], skipped: "firms-non-configure" });
    var base = CFG.firmsProxy || CFG.firmsUrl + "/" + CFG.firmsKey + "/" + CFG.firmsSource;
    var url = base + "/" + [b.w, b.s, b.e, b.n].map(function (v) { return v.toFixed(3); }).join(",") + "/" + (CFG.firmsDays || 3);
    return fetch(url).then(function (r) { if (!r.ok) throw new Error("FIRMS " + r.status); return r.text(); }).then(function (txt) {
      var lines = txt.trim().split(/\r?\n/), h = lines.shift().split(","), ix = function (n) { return h.indexOf(n); };
      var iLa = ix("latitude"), iLo = ix("longitude"), iD = ix("acq_date"), iT = ix("acq_time"), iC = ix("confidence"), iF = ix("frp");
      var items = lines.map(function (l) {
        var c = l.split(",");
        return { id: c[iLa] + "_" + c[iLo] + "_" + c[iD] + "_" + c[iT], lat: +c[iLa], lon: +c[iLo], date: c[iD], time: c[iT], conf: c[iC], frp: +c[iF] };
      }).filter(function (x) { return isFinite(x.lat) && isFinite(x.lon); });
      return { items: items };
    });
  }
  function fetchAlerts(b) {
    if (!CFG.alertsUrl) return Promise.resolve({ items: [], skipped: "alertes-non-configurees" });
    var url = CFG.alertsUrl + (CFG.alertsUrl.indexOf("?") < 0 ? "?" : "&") + "bbox=" + [b.w, b.s, b.e, b.n].map(function (v) { return v.toFixed(3); }).join(",");
    return fetch(url).then(function (r) { if (!r.ok) throw new Error("alertes " + r.status); return r.json(); }).then(function (a) {
      return { items: (a || []).map(function (x, i) { x.id = x.id || ("a" + i + "_" + (x.from || "")); return x; }) };
    });
  }

  /* ---------- Météo (mêmes paramètres que l'appli, pour réutiliser le cache) ---------- */
  function wxUrl(la, lo) {
    return (CFG.weatherBase || "https://api.open-meteo.com/v1/forecast") + "?latitude=" + la + "&longitude=" + lo +
      "&current=temperature_2m,weather_code,wind_speed_10m&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,wind_gusts_10m_max&timezone=auto&forecast_days=16";
  }
  function samplePoints(opt) {
    var pts = [];
    if (opt.track) {
      var tr = opt.track, acc = 0, last = tr[0]; pts.push(last);
      tr.forEach(function (p) { acc += hav(last[0], last[1], p[0], p[1]); last = p; if (acc >= 80 && pts.length < 12) { pts.push(p); acc = 0; } });
    } else {
      var b = opt.bounds, n = 3;
      for (var i = 0; i < n; i++) for (var j = 0; j < n; j++) pts.push([b.s + (b.n - b.s) * (i + 0.5) / n, b.w + (b.e - b.w) * (j + 0.5) / n]);
    }
    return pts.map(function (p) { return [Math.round(p[0] * 100) / 100, Math.round(p[1] * 100) / 100]; });
  }
  function fetchWeather(opt, onP) {
    var pts = samplePoints(opt), k = 0, ok = 0;
    return pts.reduce(function (p, pt) {
      return p.then(function () { return bfetch(wxUrl(pt[0], pt[1])).then(function () { ok++; }).catch(function () {}); })
        .then(function () { k++; if (onP) onP(k / pts.length); });
    }, Promise.resolve()).then(function () { return ok; });
  }

  /* ---------- fetch avec repli IndexedDB (météo, géocodage) ---------- */
  function kindOf(u) { return (/open-meteo\.com\/v1\/forecast/.test(u) || (CFG.weatherBase && u.indexOf(CFG.weatherBase) === 0)) ? "wx" : /geocoding-api\.open-meteo/.test(u) ? "geo" : "x"; }
  function llOf(u) { var a = /latitude=(-?[\d.]+)/.exec(u), o = /longitude=(-?[\d.]+)/.exec(u); return a && o ? [+a[1], +o[1]] : null; }
  function lookup(url) {
    return get("http", url).then(function (hit) {
      if (hit) return hit;
      var ll = llOf(url);
      if (kindOf(url) !== "wx" || !ll) return null;
      return getAll("http").then(function (all) {
        var best = null, bd = 30; /* km */
        all.forEach(function (e) { if (e.kind === "wx" && e.ll) { var d = hav(ll[0], ll[1], e.ll[0], e.ll[1]); if (d < bd) { bd = d; best = e; } } });
        return best;
      });
    });
  }
  function prune() {
    getAll("http").then(function (all) {
      if (all.length <= 400) return;
      all.sort(function (a, b) { return a.t - b.t; }).slice(0, all.length - 400).forEach(function (e) { del("http", e.url); });
    }).catch(function () {});
  }
  function bfetch(url, init) {
    var key = typeof url === "string" ? url : url.url;
    var isGet = !init || !init.method || init.method === "GET";
    function fromCache(err) {
      return lookup(key).then(function (hit) {
        if (hit) return new Response(hit.body, { status: 200, headers: { "Content-Type": hit.ct || "application/json", "X-BA-Offline": "1", "X-BA-Cached-At": String(hit.t) } });
        throw err || new TypeError("hors-ligne : aucune donnée enregistrée");
      });
    }
    if (!isGet) return fetch(url, init);
    /* API d'échange : jamais mise en cache locale (réponses privées) */
    if ((CFG.reportsApi && key.indexOf(CFG.reportsApi) === 0) || (init && init.headers && JSON.stringify(init.headers).toLowerCase().indexOf("x-token") >= 0)) return fetch(url, init);
    if (navigator.onLine === false) return fromCache();
    return fetch(url, init).then(function (r) {
      if (r.ok) {
        var c = r.clone();
        c.text().then(function (body) { return put("http", { url: key, t: Date.now(), kind: kindOf(key), ll: llOf(key), body: body, ct: c.headers.get("content-type") }); })
          .then(prune).catch(function () {});
      }
      return r;
    }, function (err) { return fromCache(err); });
  }

  /* ---------- Téléchargement d'une zone ---------- */
  function uid() { return "z" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5); }
  function downloadArea(opt) {
    if (!CFG.tileDownload) return Promise.reject(new Error("Le téléchargement des cartes est désactivé dans cette version bêta (autorisation du fournisseur de cartes en attente)."));
    if (navigator.onLine === false) return Promise.reject(new Error("Connexion nécessaire pour télécharger une zone."));
    var track = opt.track && opt.track.length > 1 ? opt.track : null;
    var bounds = opt.bounds || (track ? bboxOfTrack(track, 0) : null);
    if (!bounds) return Promise.reject(new Error("Zone vide."));
    var o = { track: track, bounds: track ? bboxOfTrack(track, (CFG.corridorKm || 8)) : bounds };
    var pl = plan(o), W = { tiles: 0.7, poi: 0.15, fires: 0.05, wx: 0.1 }, base = 0, id = opt.id || uid();
    function rep(phase, f, p) { if (opt.onProgress) opt.onProgress(Math.min(1, base + W[phase] * p), phase); }
    var sum = { id: id, name: opt.name || "Zone", bounds: o.bounds, created: Date.now(), zmax: pl.zmax, tiles: 0, tileFail: 0, poi: 0, fires: 0, alerts: 0, wx: 0, notes: [] };
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(function () {});
    rep("tiles", 0, 0);
    return fetchTiles(pl.tiles, function (p) { rep("tiles", 0, p); }, opt.signal).then(function (r) {
      sum.tiles = r.urls.length; sum.tileFail = r.fail; sum.tileUrls = r.urls; base = W.tiles;
      return fetchPOI(o, function (p) { rep("poi", 0, p); }).then(function (a) { sum.poi = a.length; return bulkPut("poi", a); }, function () { sum.notes.push("poi-echec"); });
    }).then(function () {
      base = W.tiles + W.poi;
      return fetchFires(o.bounds).then(function (r) { sum.fires = r.items.length; if (r.skipped) sum.notes.push(r.skipped); return bulkPut("fires", r.items); }, function () { sum.notes.push("incendies-echec"); })
        .then(function () { return fetchAlerts(o.bounds).then(function (r) { sum.alerts = r.items.length; if (r.skipped) sum.notes.push(r.skipped); return bulkPut("alerts", r.items); }, function () { sum.notes.push("alertes-echec"); }); });
    }).then(function () {
      base = W.tiles + W.poi + W.fires;
      return fetchWeather(track ? { track: track } : { bounds: o.bounds }, function (p) { rep("wx", 0, p); }).then(function (n) { sum.wx = n; });
    }).then(function () { sum.updated = Date.now(); return put("areas", sum); }).then(function () { if (opt.onProgress) opt.onProgress(1, "done"); return sum; });
  }
  function areas() { return getAll("areas"); }
  function deleteArea(id) {
    return getAll("areas").then(function (all) {
      var keep = {}, gone = null;
      all.forEach(function (a) { if (a.id === id) gone = a; else (a.tileUrls || []).forEach(function (u) { keep[u] = 1; }); });
      return del("areas", id).then(function () {
        if (!gone) return;
        return caches.open(TILE_CACHE).then(function (c) { return Promise.all((gone.tileUrls || []).filter(function (u) { return !keep[u]; }).map(function (u) { return c.delete(u); })); });
      });
    });
  }
  function clearAll() {
    return Promise.all(["http", "poi", "fires", "alerts", "areas"].map(clear)).then(function () { return caches.delete(TILE_CACHE); });
  }

  /* ---------- Lecture hors-ligne ---------- */
  function near(items, lat, lon, km) {
    return items.map(function (x) { x.d = hav(lat, lon, x.lat, x.lon); return x; }).filter(function (x) { return x.d <= km; }).sort(function (a, b) { return a.d - b.d; });
  }
  function poiNear(lat, lon, km, types) {
    return getAll("poi").then(function (all) { return near(all.filter(function (x) { return !types || types.indexOf(x.type) >= 0; }), lat, lon, km || 25); });
  }
  /* Recherche en direct autour d'une position (Overpass), enregistrée dans IndexedDB ;
     sans réseau ou en cas d'échec : points déjà enregistrés. Retourne {items, cached}. */
  function poiLive(lat, lon, km, types) {
    km = km || 10;
    var f = "(around:" + Math.round(km * 1000) + "," + lat.toFixed(5) + "," + lon.toFixed(5) + ")";
    var timeout = new Promise(function (_, rej) { setTimeout(function () { rej(new Error("delai")); }, 30000); });
    var run = navigator.onLine === false ? Promise.reject(new Error("hors-ligne")) : Promise.race([overpass(f, types), timeout]);
    return run.then(function (a) {
      return bulkPut("poi", a).catch(function () {}).then(function () {
        return { items: near(a.filter(function (x) { return !types || types.indexOf(x.type) >= 0; }), lat, lon, km), cached: false };
      });
    }).catch(function () {
      return poiNear(lat, lon, km, types).then(function (items) { return { items: items, cached: true }; });
    });
  }

  /* ---------- Parkings à moins de 300 m d'un service d'urgence (OpenStreetMap), à la demande, mémorisés 14 jours ---------- */
  var PK_Q = Promise.resolve();
  function parkingFor(x) {
    var key = "ba-park-" + x.id, now = Date.now();
    try { var c = JSON.parse(localStorage.getItem(key) || "null"); if (c && now - c.t < 14 * 864e5) return Promise.resolve(c.v); } catch (e) { /* ignoré */ }
    var job = PK_Q.then(function () {
      if (navigator.onLine === false) throw new Error("hors-ligne");
      var q = '[out:json][timeout:25];nwr["amenity"="parking"](around:300,' + x.lat.toFixed(5) + "," + x.lon.toFixed(5) + ");out center tags 25;";
      return fetch(CFG.overpassUrl, { method: "POST", body: "data=" + encodeURIComponent(q), headers: { "Content-Type": "application/x-www-form-urlencoded" } })
        .then(function (r) { if (!r.ok) throw new Error("Overpass " + r.status); return r.json(); });
    }).then(function (j) {
      var items = (j.elements || []).map(function (el) {
        var tg = el.tags || {}, la = el.lat != null ? el.lat : el.center && el.center.lat, lo = el.lon != null ? el.lon : el.center && el.center.lon;
        if (la == null || lo == null) return null;
        if (tg.parking === "street_side" || tg.parking === "lane" || tg.access === "private") return null;
        return { d: hav(x.lat, x.lon, la, lo), name: tg.name || "", height: tg.maxheight || "", length: tg.maxlength || "", hgv: tg["capacity:hgv"] || "", bus: tg["capacity:bus"] || "", kind: tg.parking || "", fee: tg.fee || "", access: tg.access || "" };
      }).filter(Boolean).sort(function (a, b) { return a.d - b.d; });
      var v = { items: items };
      try { localStorage.setItem(key, JSON.stringify({ t: now, v: v })); } catch (e) { /* ignoré */ }
      return v;
    });
    PK_Q = job.catch(function () {}).then(function () { return new Promise(function (r) { setTimeout(r, 700); }); });
    return job;
  }
  function firesNear(lat, lon, km) { return getAll("fires").then(function (a) { return near(a, lat, lon, km || 50); }); }
  function alertsAll() { return getAll("alerts"); }
  function counts() {
    return Promise.all([getAll("poi"), getAll("fires"), getAll("alerts"), getAll("areas"), getAll("http")]).then(function (r) {
      var byType = {}; r[0].forEach(function (x) { byType[x.type] = (byType[x.type] || 0) + 1; });
      return { poi: r[0].length, byType: byType, fires: r[1].length, alerts: r[2].length, areas: r[3].length, http: r[4].length };
    });
  }
  function storage() {
    if (navigator.storage && navigator.storage.estimate) return navigator.storage.estimate().then(function (e) { return { usage: e.usage || 0, quota: e.quota || 0 }; });
    return Promise.resolve({ usage: 0, quota: 0 });
  }

  window.BAOff = {
    fetch: bfetch, downloadArea: downloadArea, plan: plan, areas: areas, deleteArea: deleteArea, clearAll: clearAll,
    poiNear: poiNear, poiLive: poiLive, poiAlong: poiAlong, parkingFor: parkingFor, firesNear: firesNear, alerts: alertsAll, counts: counts, storage: storage,
    bboxAround: bboxAround, hav: hav, TILE_CACHE: TILE_CACHE,
    online: function () { return navigator.onLine !== false; }
  };
})();
