# Barouders & Co – PWA hors-ligne : guide de déploiement

## 1. Structure des fichiers à publier

```
pwa-deploy/
├── index.html            L'application (React + Tailwind + Leaflet, tout en un)
├── sw.js                 Service worker : précache de l'interface, tuiles, page de secours
├── manifest.json         Manifeste PWA (nom, icônes, mode « standalone »)
├── offline.js            Couche hors-ligne : IndexedDB + cache des cartes + téléchargement de zones
├── config.js             Réglages (fournisseur de cartes, Overpass, météo, incendies, alertes)
├── offline.html          Page affichée si l'appli n'a jamais été chargée et que le réseau manque
├── logo.svg
├── icons/
│   ├── icon-192.png
│   ├── icon-512.png
│   └── icon-maskable-512.png
├── _headers              En-têtes HTTP pour Netlify / Cloudflare Pages
└── README_DEPLOIEMENT.md
```

Tous les fichiers vont à la **racine du même site, en HTTPS** (obligatoire pour un service worker,
sauf sur `localhost`).

## 2. Ce qui fonctionne sans réseau

| Élément | Où c'est stocké | Comment |
|---|---|---|
| Interface (HTML, scripts, icônes) | Cache Storage `ba-shell-<version>` | Précache à l'installation, mise à jour en arrière-plan |
| Bibliothèques (React, Tailwind, Babel, Leaflet) | Même cache | Copiées depuis les CDN à l'installation |
| Cartes | Cache Storage `ba-tiles-v1` | Zones téléchargées par l'utilisateur (couloir autour d'une trace, ou rayon autour de sa position) |
| Points d'eau, stations-service, pharmacies, hôpitaux, garages, pneus | IndexedDB `poi` | Requête Overpass (OpenStreetMap) au téléchargement |
| Incendies | IndexedDB `fires` | NASA FIRMS (si clé ou proxy configuré) |
| Alertes officielles | IndexedDB `alerts` | Votre point d'accès `alertsUrl` (voir §4) |
| Météo | IndexedDB `http` | Chaque réponse Open-Meteo est gardée ; hors-ligne, la prévision la plus proche (≤ 30 km) est servie |
| Zones téléchargées | IndexedDB `areas` | Nom, emprise, date, comptes ; suppression possible |
| Road-book importé (GPX) | localStorage `ba-rb` | Trace et points de passage |

Dans l'appli : **menu › Mode hors-ligne** (télécharger autour de soi, voir et supprimer les zones, chercher
points d'eau et stations sans réseau) et **Préparer › étape 4 › Voir et suivre sur la carte › Télécharger la zone**
(couloir autour de la trace). Un bandeau « Hors ligne » s'affiche quand le réseau manque, et une invitation
« Nouvelle version disponible » quand vous publiez une mise à jour.

## 3. Mise en ligne

1. Copier le dossier à la racine d'un hébergement statique HTTPS (Netlify, Cloudflare Pages, Vercel,
   GitHub Pages, Nginx…).
2. Vérifier que `sw.js`, `index.html`, `config.js`, `offline.js` et `manifest.json` ne sont **pas** mis en cache
   longtemps par le serveur (fichier `_headers` fourni ; sous Nginx : `add_header Cache-Control "no-cache";`
   sur ces fichiers, et `types { application/manifest+json json; }` pour le manifeste).
3. Ouvrir le site une première fois **avec du réseau** : le service worker s'installe et copie l'interface.
4. Pour chaque nouvelle version : changer `VERSION` en tête de `sw.js` (ex. `ba-v1.0.1`). Les utilisateurs voient
   alors « Nouvelle version disponible » et touchent « Actualiser ».

### Test hors-ligne (Chrome)
DevTools › Application › Service Workers (« activated and running ») › cocher **Offline** › recharger.
Application › Cache Storage / IndexedDB pour voir le contenu. Lighthouse › PWA pour l'audit d'installation.

## 4. À régler avant la production (config.js)

- **Fond de carte** (`tileUrl`) : la valeur par défaut (serveurs OpenStreetMap) sert aux tests ; leur règle d'usage
  **interdit le téléchargement massif**. Prendre un fournisseur qui l'autorise (MapTiler, Stadia, tuiles
  hébergées chez vous) et relever `maxTiles` (2 500 par défaut).
- **Overpass** (`overpassUrl`) : le serveur public a des limites ; prévoir votre propre instance ou un proxy.
- **Météo** : Open-Meteo demande une licence commerciale pour un usage professionnel.
- **Incendies** : la clé NASA FIRMS ne doit pas être dans le navigateur. Créer un petit proxy (fonction serveur) qui ajoute
  la clé et renvoie le CSV, puis renseigner `firmsProxy` (l'adresse reçoit `/<ouest,sud,est,nord>/<jours>`).
  EFFIS (Copernicus) n'est pas branché : ses services n'ont pas de format unique ; à ajouter derrière le même proxy.
- **Alertes officielles** (Météo-France Vigilance, Meteoalarm, préfectures) : ces flux n'ont en général pas de CORS.
  Créer un point d'accès `alertsUrl` qui renvoie, pour `?bbox=ouest,sud,est,nord`, un JSON :
  `[{ "id": "...", "level": "orange", "type": "incendie", "title": "...", "text": "...", "from": "...", "to": "...", "lat": 0, "lon": 0 }]`.
- **Bibliothèques** : l'appli charge React, Tailwind (mode CDN), Babel et Leaflet depuis des CDN, copiés ensuite
  dans le cache. Pour la production, il est préférable de les compiler et de les héberger soi-même
  (Tailwind CLI v3, esbuild ou Vite) : démarrage plus rapide, pas de dépendance à un CDN, et ajouter les fichiers à `SHELL` dans `sw.js`.

## 5. Limites à connaître

- Hors-ligne, les points d'eau, stations et incendies sont ceux du dernier téléchargement : ils peuvent être périmés. L'appli le dit.
- iPhone : installer l'appli sur l'écran d'accueil ; Safari peut vider les données d'un site peu utilisé. L'appli demande le
  stockage persistant lors d'un téléchargement, mais Apple ne le garantit pas. Position GPS écran verrouillé limitée.
- Taille : environ 15 à 20 Ko par tuile ; une zone de quelques milliers de tuiles pèse quelques dizaines de Mo.
- Le calcul d'itinéraire (OSRM) et la recherche de lieux (Nominatim) restent en ligne.
- Les services publics de secours ne sont pas joints par l'appli : elle affiche les numéros (112).

## 6. Ce qui a été testé, et ce qui ne l'a pas été

Testé dans un navigateur de test, avec des serveurs simulés : installation du service worker, précache de l'interface,
téléchargement d'une zone le long d'une trace (cartes, points d'intérêt, incendies, météo), lecture hors réseau
des tuiles, de la météo la plus proche et des points d'intérêt, page de secours, suppression d'une zone,
écrans « Mode hors-ligne » et « Télécharger la zone » de l'appli, bandeau hors ligne.

**Non testé** : copie réelle des bibliothèques depuis les CDN (réseau bloqué dans l'environnement de test),
requêtes réelles vers Overpass, NASA FIRMS, Open-Meteo et un fournisseur de cartes, installation sur de vrais
téléphones (Android, iPhone), comportement avec de gros volumes. À vérifier avant la mise en production.

## 7. Nouveautés (v1.1.0 et v1.2.0)

- Bloc « Autour de moi, données réelles » (Tableau de bord) : position GPS, points d'eau et stations (Overpass), météo 5 jours (Open-Meteo), bouton « Y aller » (Google Maps, Apple Plans, Organic Maps).
- Suivi « En piste » en plein écran, avec compteur de km, bouton Paysage et menu latéral (navigation incluse). Sur iPhone, Safari n'a pas de vrai plein écran : installer l'app sur l'écran d'accueil.
- Mode tablette et mode paysage ; bouton « Paysage » réservé à la maquette.
- Destination : régions officielles de chaque pays et 26 cantons suisses ; Suisse ajoutée aux pays.
- Titres du kilométrage prévu adaptés (road-book, trace, piste sans road-book, route).
- Voyages archivés : transfert d'un dossier choisi à un autre voyageur (fichier .barouders.json) et import.
- Check-lists : déplacer un article vers une de ses familles ou listes libres.
- Voyageurs en préparation : filtre « Même région » et onglet « Inviter dans un groupe ».
- Assistant : envoi d'une photo (lecture EXIF position + date) ou d'une capture (lieu saisi) pour la placer sur la carte. La recherche de lieu utilise Nominatim (OpenStreetMap) : usage modéré, connexion requise.
- Tuto : son de moteur retiré (page 6), effets sonores réduits.
- sw.js : VERSION passée à ba-v1.2.0 pour forcer la mise à jour chez les utilisateurs déjà installés. Pensez à la changer à chaque nouveau dépôt.
- Signalements de road-book (v1.2.0) : alertes par road-book suivi, export/import GeoJSON, serveur d'échange optionnel (`reportsApi` dans config.js). Voir API_SIGNALEMENTS.md.

## 8. Dépôt GitHub

Déposez à la racine du dépôt les fichiers de la section 1 (index.html, sw.js, manifest.json, config.js, offline.js, offline.html, logo.svg, dossier icons/). index.html et sw.js seuls ne suffisent pas : l'application charge aussi config.js et offline.js, et sw.js les précache.

## 9. Nouveautés v1.3.0 et v1.4.0

- **Demande d'aide entre applications** (onglet Entraide) et **Confirmer / Disparu** envoyés au serveur : voir `API_SIGNALEMENTS.md` §3 et §5.
- **Demande d'aide sans compte** : le bouton « J'ai besoin d'aide maintenant » de l'écran d'accueil mène directement à la demande. Proposer son aide et échanger restent réservés aux comptes.
- **Signaler un changement** : les road-books renseignés dans Préparer sont proposés en un appui (éditeur, numéro ou nom). Le message à l'éditeur s'ouvre une seule fois dans la messagerie ; ensuite le signalement indique qu'il a été préparé.
- **Notifications push** : `sw.js` (version `ba-v1.4.0`) gère la réception. Il faut le serveur de référence (`barouders-server`) et `reportsApi` dans `config.js`. HTTPS obligatoire.

## 10. Branche de test « parcours d'aide » (v1.4.1)

Un seul parcours est branché de bout en bout : A publie une demande non urgente (zone ~2 km), B la voit sur un autre téléphone et répond, A lit la réponse et clôture.
- Une demande non urgente (Info/Urgent) lancée depuis « J'ai besoin d'aide » ouvre l'écran « Demande d'aide entre applications » ; plus aucune réponse simulée. « Envoyée » n'apparaît qu'après confirmation du serveur (201). Les niveaux « Critique » et la catégorie médicale ne sont pas modifiés.
- Les réponses sont rechargées automatiquement (à l'ouverture, puis toutes les 20 s) et après rechargement de la page.
- Seul l'auteur (jeton propre à la demande) peut lire les réponses, partager sa position et clore ; le serveur répond 401 sinon.
- `sw.js` et `offline.js` ne mettent jamais en cache l'API (chemins /help /reports /travellers /push, en-têtes X-Token / X-Device).
- `config.js` : `tileDownload: false` désactive le téléchargement des cartes tant que le fournisseur de tuiles ne l'autorise pas.
