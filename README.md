# Serveur Barouders & Co (référence, v0.1)

Serveur d'échange pour les **signalements de road-book** et les **demandes d'aide**. Une seule dépendance : Node ≥ 22.5
(base SQLite intégrée à Node). Aucun `npm install`.

```bash
node --no-warnings test.js        # 66 vérifications de bout en bout (signalements, aide, notifications)
node --no-warnings test-push.js   # chiffrement Web Push contre l'exemple de la RFC 8291
PORT=8787 ALLOWED_ORIGIN=https://votre-appli.example ADMIN_TOKEN=<secret long> node --no-warnings server.js
```

Puis, dans l'application (`config.js`) : `reportsApi: "https://votre-serveur.example"`.

## Réglages (variables d'environnement)

| Variable | Défaut | Rôle |
|---|---|---|
| `PORT` | 8787 | Port d'écoute |
| `DB_PATH` | `barouders.db` | Fichier de base de données (à sauvegarder) |
| `ALLOWED_ORIGIN` | `*` | Origine autorisée (CORS) : mettre l'adresse exacte de l'application |
| `ADMIN_TOKEN` | vide | Jeton de modération. Vide = routes `/admin` fermées |
| `HELP_ENABLED` | `0` | `1` ouvre les demandes d'aide (voir « Avant d'ouvrir ») |
| `POSTS_PER_HOUR` | 30 | Envois par adresse et par heure |
| `HIDE_AFTER` | 3 | Nombre de « disparu » qui masque un signalement (à fixer avec les participants) |
| `TEMP_DAYS` | 60 | Durée de vie d'un signalement temporaire |
| `REPORT_KEEP_DAYS` | 365 | Conservation des signalements |
| `HELP_HOURS` | 24 | Durée maximale d'une demande d'aide |
| `HELP_KEEP_H` | 24 | Délai entre la clôture d'une demande et la suppression des échanges |
| `VAPID_FILE` | `vapid.json` | Clés des notifications, créées au premier lancement. **À sauvegarder** : les perdre oblige chaque voyageur à se réabonner |
| `VAPID_SUBJECT` | `mailto:contact@example.org` | Contact du gestionnaire, transmis aux services de notifications : à remplacer |
| `PUSH_PER_DAY` | 12 | Notifications maximum par appareil et par jour |

## Routes

Signalements : `POST /reports`, `GET /reports?rb=<clés>&since=<ms>`, `POST /reports/<id>/vote` (`{"v":"confirm"|"gone"}`).
Demandes d'aide (si ouvertes) : `POST /help`, `GET /help?country=MA&area=…`, `POST|GET /help/<id>/replies`,
`POST /help/<id>/share`, `GET /help/<id>/location?reply=<id>`, `POST /help/<id>/close`, `POST /help/<id>/report`,
`POST /travellers`, `GET /travellers/count`. Notifications : `GET /push/key`, `POST /push/subscribe`, `POST /push/unsubscribe`. Modération : `GET /admin/queue`, `POST /admin/(reports|help)/<id>/(hide|show|delete)`
avec `Authorization: Bearer <ADMIN_TOKEN>`. Formats : `API_SIGNALEMENTS.md`.

## Ce que le serveur fait déjà

- Valide et nettoie chaque message ; **recalcule** la clé du road-book ; refuse e-mail, téléphone et lien dans les textes.
- Limite les envois par adresse. **L'adresse n'est jamais écrite sur disque** : seule une empreinte en mémoire, changée chaque jour.
- Masque un signalement après plusieurs « disparu » ; un vote par personne et par jour.
- Demandes d'aide : refuse tout « danger vital » ; **position publique ramenée au centre d'une case d'environ 2 km** ; position
  exacte transmise seulement à un répondant que l'auteur a autorisé ; jeton secret pour l'auteur ; expiration ; abus masqué dès 2 signalements.
- Supprime les données périmées toutes les 10 minutes (échanges d'une demande, déclarations de voyageurs, signalements trop anciens).

## Ce qu'il ne fait pas encore

- **Notifications push** : en place (voir `API_SIGNALEMENTS.md` §7). Chiffrement vérifié contre l'exemple de la RFC 8291 et de bout en bout avec un faux service de notifications ; **pas encore essayé avec les vrais services Google, Apple ou Mozilla**.
- **Pas de comptes ni de vérification d'identité** : un abus est limité par le débit et la modération, pas empêché.
- **Pas d'espace dédié aux éditeurs** (réponse « road-book corrigé ») : prévu dans la charte, à ajouter.
- Côté application (v1.3.0) : Confirmer / Disparu remontent vers `/vote`, et l'écran « Demande d'aide entre applications » (onglet Entraide) est branché sur ces routes. Testé de bout en bout contre ce serveur ; pas encore sur de vrais téléphones.
- Pas testé en charge ni derrière un vrai hébergeur. Derrière un proxy, vérifier que `x-forwarded-for` est bien fourni
  (sinon toutes les personnes partagent la même limite).

## Avant d'ouvrir au public

1. **Hébergement** : HTTPS obligatoire, sauvegarde de `barouders.db`, jeton `ADMIN_TOKEN` long et secret.
2. **Textes** : conditions d'utilisation, politique de confidentialité, mentions de l'hébergeur et contact. Les faire relire par
   un juriste (responsabilité de l'hébergeur, RGPD). Ce n'est pas un conseil juridique.
3. **Demandes d'aide** : garder `HELP_ENABLED=0` tant qu'il n'y a pas eu de test dans une zone pilote et une validation juridique.
4. **Modération** : quelqu'un doit consulter `/admin/queue` régulièrement ; sans cela, les abus restent.
