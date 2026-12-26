# Échange de signalements de road-book : format et serveur

Objectif : qu'un signalement (piste coupée, pont emporté, gué impraticable…) soit rattaché au **road-book** et non à
l'application qui l'a émis, afin que tous les voyageurs qui suivent ce road-book soient prévenus, quelle que soit
l'application qu'ils utilisent pour la carte.

## 1. État actuel de l'application (v1.2.0)

- Formulaire « Signaler un changement sur le road-book » (existant) : le signalement est maintenant enregistré avec les
  références du road-book (éditeur, titre, repère) et sa position.
- **Alertes sur mes road-books** : on suit des road-books (automatiquement dès qu'on en signale un, ou ceux du voyage) ;
  les signalements reçus s'affichent avec un badge 🔔 sur le bouton du tableau de bord.
- **Export / import** au format GeoJSON (ci-dessous) : fonctionne sans serveur, par fichier (message, mail, partage).
- **Serveur d'échange** : désactivé par défaut. Pour l'activer, renseigner `reportsApi` dans `config.js`.
  Sans serveur, les exemples affichés sont des données de démonstration.

## 2. Format d'un signalement (GeoJSON, `ba-roadbook-report/1`)

```json
{
  "type": "Feature",
  "geometry": { "type": "Point", "coordinates": [0.62, 40.72] },
  "properties": {
    "schema": "ba-roadbook-report/1",
    "id": "identifiant unique (60 car. max)",
    "roadbook": {
      "publisher": "Vibraction",
      "title": "RB20 – Delta de l'Ebre-Valence",
      "key": "vibraction|rb20",
      "ref": "Étape 3, km 58"
    },
    "kind": "closed_path | bridge_destroyed | blocked | ford_impassable | degraded_track | private_barrier | legal_ban | other",
    "duration": "permanent | temporary | unknown",
    "note": "texte libre (500 car. max)",
    "photos": 0,
    "reportedAt": "2026-12-21T08:12:00Z",
    "source": { "app": "Barouders & Co" },
    "author": null
  }
}
```

Règles :
- **Clé du road-book** : `key` = éditeur + numéro (`rb20`) ou titre normalisé (minuscules, sans accents). Le client la recalcule
  lui-même à la réception, il ne fait pas confiance à celle de l'émetteur.
- **Aucun contenu payant** : un signalement ne contient jamais de trace GPX ni de texte du road-book, seulement sa référence.
- **Auteur** : pseudonyme facultatif, `null` si anonyme. Pas d'adresse e-mail dans le format.
- **Position** : coordonnées du point signalé, pas la position de l'utilisateur au moment de l'envoi si elle diffère.
- Le client rejette tout fichier dont `schema` ne commence pas par `ba-roadbook-report/`, sans point valide ou sans titre.

## 3. API du serveur d'échange (proposition)

| Méthode | Chemin | Rôle |
|---|---|---|
| `POST` | `/reports` | Reçoit un signalement (corps GeoJSON ci-dessus). Réponse `201`. |
| `GET` | `/reports?rb=<clé1>,<clé2>&since=<ms>` | Renvoie une `FeatureCollection` des signalements récents pour ces road-books. |

À prévoir côté serveur (non fourni) :
- **CORS** pour l'origine de l'application ; HTTPS obligatoire.
- **Limitation de débit** par adresse et par jour ; taille maximale du corps (quelques ko).
- **Modération** : signalement masqué après plusieurs « disparu / faux » (les boutons Confirmer / Disparu existent dans l'application,
  mais ne remontent pas encore au serveur) ; possibilité pour l'éditeur du road-book de répondre ou de clore.
- **Données personnelles (RGPD)** : base légale, durée de conservation (ex. 12 mois), droit de suppression. Ne pas conserver
  l'adresse IP au-delà de la lutte contre l'abus. Les positions sont celles de points de piste, pas celles des voyageurs.
- **Notifications push** : non incluses. Elles demandent un abonnement Web Push côté serveur ; sans cela, les alertes
  s'actualisent à l'ouverture de l'application et au retour du réseau.
- **Urgence** : ce canal ne remplace jamais le 112 ni une balise satellite. Aucune garantie de délai de livraison.

## 4. Échange avec d'autres applications

Aucune application tierce n'est connectée aujourd'hui, et rien ne garantit qu'elles proposent une interface. Le format ci-dessus
est volontairement simple et ouvert pour qu'elles (ou les éditeurs de road-books) puissent le lire ou l'écrire si elles le souhaitent.
Ne jamais récupérer leurs signalements sans leur accord : voir leurs conditions d'utilisation.

## 5. Demandes d'aide entre applications (client v1.3.0 et serveur de référence disponibles)

Un voyageur en panne ou en difficulté **non vitale** prévient les voyageurs de la région, quelle que soit leur application.
Ce canal ne remplace jamais le 112 ni le SOS d'une balise satellite : chaque application l'indique avant l'envoi.
Il n'est ouvert qu'après un test en zone pilote et une validation juridique (voir la charte).

### 5.1 Format (GeoJSON, `ba-help-request/1`)

```json
{
  "type": "Feature",
  "geometry": { "type": "Point", "coordinates": [-5.8, 31.2] },
  "properties": {
    "schema": "ba-help-request/1",
    "id": "identifiant unique (60 car. max)",
    "need": "breakdown | stuck | tyre | fuel | tool_part | advice | other",
    "severity": "nonvital",
    "note": "texte libre (300 car. max, sans numéro ni e-mail)",
    "region": { "country": "MA", "area": "Drâa-Tafilalet" },
    "createdAt": "2026-12-21T08:12:00Z",
    "expiresAt": "2026-12-22T08:12:00Z",
    "status": "open | answered | closed",
    "source": { "app": "Barouders & Co" },
    "author": "pseudonyme ou null"
  }
}
```

Règles :
- **Position floutée** : le serveur ramène `coordinates` au centre d'une case d'environ 2 km (jamais la position exacte). La position exacte n'est
  transmise qu'à la personne qui répond, avec l'accord de l'auteur (route privée `/help/<id>/location`, jamais publique).
- **`severity`** vaut toujours `nonvital`. Une demande qui mentionne un danger vital est refusée par le client, qui renvoie vers le 112 / la balise.
- **Aucune donnée de contact** (numéro, e-mail) dans le format ni dans la note. Le serveur rejette ce qui y ressemble.
- **Durée de vie** : `expiresAt` obligatoire (24 h proposées, maximum à fixer). Une demande close ou expirée n'est plus diffusée.
- **Auteur** : pseudonyme facultatif.

### 5.2 Appels (proposition)

| Méthode | Chemin | Rôle |
|---|---|---|
| `POST` | `/help` | Crée une demande (corps GeoJSON ci-dessus). Réponse `201` avec `id` et un jeton de gestion à conserver par l'auteur. |
| `GET` | `/help?country=<MA>&area=<zone>&since=<ms>` | Demandes ouvertes, positions floutées, pour les régions où le voyageur s'est déclaré. |
| `POST` | `/help/<id>/replies` | Un voyageur propose son aide (message court, pseudonyme). Réponse `201`. |
| `GET` | `/help/<id>/replies` | Réponses, pour l'auteur (jeton de gestion) et pour les répondants. |
| `POST` | `/help/<id>/messages` | Discussion de groupe de la demande. Corps : `{"message":"…","reply":"<id de réponse>"}` (le répondant ajoute son `reply`, l'auteur non). En-tête `X-Token` : jeton de l'auteur ou du répondant. Ni numéro, ni e-mail, ni lien. `201`. |
| `GET` | `/help/<id>/messages?since=<ms>&reply=<id>` | Fil de discussion : les réponses puis les messages, par ordre chronologique, avec `mine` pour l'appelant. Lisible aussi après la clôture. |
| `POST` | `/help/<id>/close` | L'auteur clôt la demande (« résolu » ou « annulé »), avec son jeton. |
| `POST` | `/travellers` | Déclare un voyageur sur une région et des dates (pas de position en continu). Retire à l'expiration. |
| `POST` | `/help/<id>/report` | Signale un abus (demande fausse, commerciale, harcelante). |

À prévoir côté serveur (non fourni) :
- **Déclaration par région et dates** : une application web installée ne peut pas suivre la position en arrière-plan.
  On prévient donc les voyageurs déclarés dans la région et sur les dates, pas ceux « dans un rayon de X km ».
- **Densité affichée** : l'application montre le nombre de voyageurs déclarés dans la zone, pour ne pas donner de fausse sécurité.
- **Notifications push** (Web Push) et plafond d'alertes par voyageur et par jour, pour éviter la lassitude.
- **Limitation de débit** stricte (par appareil et par adresse), modération rapide, suspension en cas de fausse demande.
- **Conservation** : contenu des échanges supprimé peu après la clôture (délai à fixer) ; seules des statistiques anonymes restent.
- **Réponse volontaire** : personne n'est tenu de répondre ; les participants et le gestionnaire ne sont pas un service de dépannage.
- **Balises satellite** : l'envoi depuis une balise (message court vers une adresse dédiée) est une piste à étudier ; la
  réglementation de chaque pays sur ces appareils est à vérifier avant de le proposer.

## 6. Gestionnaire du serveur

Au départ, le serveur est hébergé et modéré par l'application Barouders & Co. Engagements prévus dans la charte :
format et règles publics, export des données possible pour chaque participant, passage à une structure neutre au-delà d'un
seuil à fixer ensemble. Les textes de responsabilité et de données personnelles sont à faire valider par un juriste.

## 7. Notifications push (client v1.4.0, serveur de référence)

Le voyageur active les notifications dans l'application (écran « Alertes sur mes road-books » ou « Demande d'aide », onglet
« Je peux aider »). Le navigateur fournit un abonnement Web Push ; l'application l'enregistre sur le serveur avec les clés des
road-books suivis et, s'il y en a une, la région déclarée. Aucune position n'est suivie.

| Méthode | Chemin | Rôle |
|---|---|---|
| `GET` | `/push/key` | Clé publique VAPID du serveur. |
| `POST` | `/push/subscribe` | `{subscription, rb:[clés], regions:[{country,area}], device, lang}` : crée ou met à jour l'abonnement. |
| `POST` | `/push/unsubscribe` | `{endpoint}` : supprime l'abonnement. |

Règles côté serveur :
- Seuls les services de notifications connus sont acceptés (Google, Mozilla, Apple, Windows) : le serveur n'envoie jamais vers une adresse quelconque.
- Message chiffré (RFC 8291) et signé (VAPID, RFC 8292). Contenu court : type de changement et titre du road-book, ou type de besoin et région. **Le texte libre n'est jamais envoyé** (il s'afficherait sur l'écran verrouillé).
- L'appareil qui a envoyé le signalement ou la demande ne reçoit pas sa propre notification (en-tête `X-Device`).
- Plafond quotidien par appareil (12 par défaut). Un abonnement qui répond 404 ou 410 est supprimé.
- Une notification ouvre l'application sur les alertes (`?push=rb`) ou sur les demandes d'aide (`?push=xh`).
- Sur iPhone, les notifications ne fonctionnent que si l'application est ajoutée à l'écran d'accueil (iOS 16.4 ou plus récent).

## Niveaux de danger d'incendie (v1.4.8)

Le serveur relaie les niveaux publiés par les services officiels (Météo-France, AEMET, IPMA, protections civiles de Sardaigne et de Grèce). Il ne les calcule pas : une personne ou un script les publie, avec la source et le lien de la carte officielle. L'application affiche toujours la source, la date de validité et l'heure de publication, et renvoie vers la carte officielle, qui fait foi.

Destinations : `FR`, `ES`, `PT`, `SAR` (Sardaigne), `GR`, `CRE` (Crète). Niveau commun : 0 faible, 1 modéré, 2 élevé, 3 très élevé ou extrême. `label` garde le libellé officiel d'origine (« Orange », « Catégorie 4 », « Muito elevado »…).

Lecture publique : `GET /fire/level?dest=FR` (ou sans `dest` pour tout). Ne renvoie que les lignes encore valables (`validFor` aujourd'hui ou plus tard) et publiées il y a moins de 72 h.

Publication (jeton d'administration) :

```
curl -X POST https://VOTRE-SERVEUR/admin/fire \
  -H "Authorization: Bearer VOTRE_ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '[{"dest":"FR","zone":"Hérault","level":2,"label":"Orange","validFor":"2026-07-09",
        "source":"Météo-France · Météo des forêts","url":"https://meteofrance.com/meteo-des-forets"}]'
```

`source` est obligatoire, `url` doit être en https, 200 lignes au plus par appel. Une ligne de même destination, zone et date en remplace une ancienne.

## Échange de numéros avec accord (v1.4.10)

Un numéro n'est jamais écrit dans le texte libre (le serveur le refuse toujours). Il passe par deux champs dédiés, chacun à l'initiative de la personne concernée :

- Le répondant peut joindre son numéro à sa réponse : `POST /help/<id>/replies` avec `"phone": "+33 6 12 34 56 78"`. Seul l'auteur de la demande le lit (`GET /help/<id>/replies`, jeton de l'auteur).
- L'auteur peut donner son numéro à UN répondant précis : `POST /help/<id>/phone` avec `{"reply": "<id de la réponse>", "phone": "…"}` (jeton de l'auteur). Ce répondant le lit avec `GET /help/<id>/phone?reply=<id>` (son jeton). Les autres répondants n'y ont pas accès.

Les numéros disparaissent avec la demande (suppression des échanges après la clôture). Ils ne sont jamais dans la liste publique. Format accepté : 6 à 15 chiffres, avec `+`, espaces, points, tirets et parenthèses. Les textes de confidentialité doivent mentionner ce traitement : à faire valider par un professionnel (RGPD).

## Prévenir l'auteur d'une demande quand un voyageur répond (v1.4.11)

À l'envoi d'une demande, le serveur retient l'identifiant d'appareil (`X-Device`) de l'auteur, sans l'adresse IP. Quand un voyageur répond, une notification « Un voyageur propose de vous aider » part vers cet appareil, s'il a activé les notifications. Elle ne contient ni le message ni le pseudo du répondant. Effacé avec la demande.

## Photos dans la discussion d'une demande (v1.5.6)
- `POST /help/:id/photo` `{photo:"data:image/jpeg;base64,…", reply?, pseudo?, caption?}` (jeton auteur ou répondant) : JPEG seulement, 320 Ko max, **3 photos au plus par personne et par demande**, métadonnées (EXIF/GPS) retirées par le serveur. Réponse `201 {id,left}`.
- `GET /help/:id/photo/:mid[?reply=]` (jeton auteur ou répondant) : `{photo:"data:image/jpeg;base64,…"}`. Jamais en cache (`no-store`).
- `GET /help/:id/messages` : les messages-photos portent `photo:true` (sans le contenu).
- Les photos sont visibles par tous les participants de la discussion et supprimées avec la demande.
