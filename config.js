/* Barouders & Co – configuration (chargée par la page ET par le service worker).
   À adapter avant la mise en production : voir README_DEPLOIEMENT.md */
self.BA_CFG = Object.assign({
  /* Fond de carte. PRODUCTION : remplacer par un fournisseur qui autorise le
     téléchargement hors-ligne (MapTiler, Stadia, vos propres tuiles PMTiles…).
     Les serveurs tile.openstreetmap.org interdisent le téléchargement massif :
     la valeur par défaut ne sert qu'aux tests et est plafonnée par maxTiles. */
  tileUrl: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
  tileAttribution: "© OpenStreetMap",
  maxTiles: 2500,          // plafond de tuiles par téléchargement (relever avec un fournisseur sous contrat)
  zoomMin: 5,
  zoomMax: 13,
  concurrency: 4,

  /* Points d'intérêt (OpenStreetMap via Overpass). En production, héberger sa
     propre instance ou passer par un proxy (limites d'usage du serveur public). */
  overpassUrl: "https://overpass-api.de/api/interpreter",
  /* Serveurs de secours (même service, autres hébergeurs) : essayés à tour de rôle si le premier refuse ou ne répond pas. */
  overpassMirrors: ["https://overpass.private.coffee/api/interpreter", "https://overpass.kumi.systems/api/interpreter"],
  corridorKm: 8,           // largeur de couloir autour d'une trace pour les POI
  poiTypes: ["water", "fuel", "pharmacy", "hospital", "garage", "tyres"],

  /* Météo (Open-Meteo : licence commerciale requise en production). */
  weatherBase: "https://api.open-meteo.com/v1/forecast",

  /* Incendies. La clé NASA FIRMS ne doit PAS rester dans le navigateur en
     production : passer par un proxy serveur (firmsUrl) qui ajoute la clé. */
  firmsKey: "",            // clé MAP_KEY de test (https://firms.modaps.eosdis.nasa.gov/api/)
  firmsUrl: "https://firms.modaps.eosdis.nasa.gov/api/area/csv",
  firmsProxy: "",          // ex. "https://api.votredomaine.fr/firms" (recommandé : la clé reste côté serveur)
  firmsSource: "VIIRS_SNPP_NRT",
  firmsDays: 3,

  /* Alertes officielles (Météo-France Vigilance, Meteoalarm, préfectures…).
     Ces flux n'ont en général pas de CORS : prévoir une petite fonction serveur
     qui renvoie du JSON : [{id, level, type, title, text, from, to, lat, lon}] */
  alertsUrl: "",           // ex. "https://api.votredomaine.fr/alertes"

  /* Échange de signalements de road-book entre voyageurs et applications (format GeoJSON ouvert,
     voir API_SIGNALEMENTS.md). Vide = mode local : export/import de fichiers seulement.
     Renseigner l'adresse d'un serveur d'échange pour activer l'envoi et les alertes automatiques. */
  /* Téléchargement hors-ligne des cartes : DÉSACTIVÉ tant que le fournisseur de tuiles ne l'autorise pas
     (tile.openstreetmap.org l'interdit). Passer à true uniquement avec un fournisseur sous contrat. */
  tileDownload: false,
  reportsApi: "https://barouders-co.alwaysdata.net",          // adresse du serveur, sans « / » final. Ex. "https://api.votredomaine.fr"
}, self.BA_CFG || {});
