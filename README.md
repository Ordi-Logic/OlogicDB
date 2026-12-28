# OlogicDB

Gestion de bases de données PostgreSQL, MySQL, MariaDB, Microsoft SQL Server, SQLite et MongoDB, depuis un navigateur.

## État actuel

Disponible :

- assistant d'installation, configuration stockée dans SQLite ou MongoDB ;
- login local, rôles (administrateur, éditeur, lecteur), accès attribué connexion par connexion ;
- gestionnaire de connexions (mots de passe chiffrés), test de connexion ;
- explorateur bases → schémas → tables/collections → colonnes, index, clés ;
- navigateur de données : pagination, tri, filtres, ajout, modification et suppression de lignes et de documents, export CSV et JSON ;
- éditeur de requêtes SQL et MongoDB avec autocomplétion, interruption, historique et requêtes enregistrées ;
- constructeur visuel : jointures, filtres, tri, agrégats ;
- journal des écritures, exportations et requêtes saisies (administrateurs) ;
- interface français / anglais, thèmes clair, sombre et système.

À venir : administration (tables, index, utilisateurs des bases, import), LDAP et SSO, assistant IA, application de bureau.

## Rôles

| Rôle | Droits sur les connexions attribuées |
|---|---|
| Lecteur | consulter, exporter, utiliser le constructeur ; saisir des requêtes seulement avec un compte en lecture seule |
| Éditeur | en plus, ajouter, modifier et supprimer des données, saisir des requêtes |
| Administrateur | tout, sur toutes les connexions, plus la gestion des comptes et le journal |

Ces droits s'appliquent dans OlogicDB. Pour une protection garantie par la base elle-même, donnez à la connexion un compte aux droits limités.

## Requêtes saisies

Une requête s'exécute avec **tous les droits du compte de base** de la connexion : un éditeur peut donc faire tout ce que ce compte permet, au-delà de la base affichée.

- **Lecteurs** : renseignez le « compte en lecture seule » de la connexion pour qu'ils puissent saisir des requêtes. OlogicDB n'analyse pas le SQL : c'est la base qui refuse les écritures, vérifiez donc les droits de ce compte. Pour SQLite, le fichier est ouvert en lecture seule, sans compte à créer.
- **SQLite** : `ATTACH`, `DETACH`, `VACUUM` et les transactions sont refusés.
- **MongoDB** : JSON uniquement, par exemple `{"collection": "clients", "find": {"ville": "Lyon"}, "sort": {"nom": 1}}`, `{"collection": "…", "aggregate": […]}` ou `{"command": {…}}`.
- **PostgreSQL et MSSQL** acceptent plusieurs instructions à la fois ; MySQL, MariaDB et SQLite une seule.
- Une requête est interrompue au bout de 60 secondes. Le résultat est limité à 100, 1 000 ou 10 000 lignes.
- **MSSQL** : dans l'éditeur, les grands décimaux perdent en précision et les dates sont arrondies à la milliseconde ; convertissez en `nvarchar` si la valeur exacte compte.

## Limites de l'édition

- Une ligne n'est modifiable que si la table a une clé primaire ou une contrainte d'unicité sur des colonnes non nulles.
- Les vues sont en lecture seule.
- Les colonnes binaires et géométriques, ainsi que les textes de plus de 20 000 caractères, ne sont pas modifiables.
- MongoDB : dans un champ modifié, la distinction entre entier et réel suit la saisie (les champs non modifiés conservent leur type).
- En SQL, une modification remplace les colonnes saisies même si quelqu'un d'autre les a changées entre-temps ; MongoDB signale le conflit.
- Un export est limité à 100 000 lignes.

## Démarrer avec Docker

```bash
docker compose up -d --build
docker compose logs ologicdb   # affiche le jeton d'installation
```

Ouvrez <http://localhost:3300> et saisissez le jeton. Le port n'est publié que sur la machine locale : pour un accès réseau, placez un proxy HTTPS devant l'application et activez les variables commentées dans `docker-compose.yml`.

Depuis le conteneur, `localhost` désigne le conteneur lui-même : indiquez l'adresse réelle du serveur de base de données.

## Développement

Node 22 ou plus récent.

```bash
npm install
npm run dev          # API sur :3300, interface sur http://localhost:5173
```

| Commande | Rôle |
|---|---|
| `npm run typecheck`, `npm run lint` | contrôles statiques |
| `npm test` | tests sans serveur externe (SQLite) |
| `npm run test:db:up` puis `npm run test:integration` | les six moteurs, dans des conteneurs jetables |
| `npm run test:db:down` | supprime ces conteneurs |
| `npm run test:e2e` | parcours dans Chromium (`npx playwright install chromium` au préalable) |
| `npm run test:e2e:integration` | idem, avec MongoDB (bases de test démarrées) |
| `npm run build && npm start` | version de production |

## Variables d'environnement

| Variable | Défaut | Rôle |
|---|---|---|
| `HOST`, `PORT` | `127.0.0.1`, `3300` | adresse d'écoute |
| `OLOGICDB_DATA_DIR` | `./data` | configuration, clé maître |
| `OLOGICDB_SECRET` | fichier `secret.key` | clé maître (32 octets en base64) |
| `OLOGICDB_SQLITE_DIRS` | `<data>/sqlite` | dossiers dont les fichiers SQLite peuvent être ouverts |
| `OLOGICDB_SECURE_COOKIE` | désactivé | `1` : cookie réservé à HTTPS |
| `OLOGICDB_TRUST_PROXY` | désactivé | `1` : faire confiance aux en-têtes du proxy |
| `OLOGICDB_SETUP_TOKEN` | aléatoire | jeton d'installation imposé |

**Sauvegarde** : conservez le dossier de données. Sans la clé maître, les mots de passe des connexions sont perdus.

## Organisation

```
apps/server       API Fastify
apps/web          interface React
packages/shared   types et schémas communs
packages/drivers  un adaptateur par moteur
```
