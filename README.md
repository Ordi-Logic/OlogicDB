# OlogicDB

Gestion de bases de données PostgreSQL, MySQL, MariaDB, Microsoft SQL Server, SQLite et MongoDB, depuis un navigateur.

## État actuel

Disponible :

- assistant d'installation, configuration stockée dans SQLite ou MongoDB ;
- login local, rôles (administrateur, éditeur, lecteur), accès attribué connexion par connexion ;
- gestionnaire de connexions (mots de passe chiffrés), test de connexion ;
- explorateur bases → schémas → tables/collections → colonnes, index, clés ;
- interface français / anglais, thèmes clair, sombre et système.

À venir : navigation et édition des données, requêtes manuelles et constructeur visuel, administration, LDAP et SSO, assistant IA, application de bureau. Les rôles éditeur et lecteur ont donc pour l'instant les mêmes droits : consulter la structure des connexions attribuées.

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
| `npm run test:e2e` | parcours complet dans Chromium (`npx playwright install chromium` au préalable) |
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
