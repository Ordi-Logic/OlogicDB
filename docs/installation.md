# Installer OlogicDB

Ce guide s'adresse à la personne qui installe et exploite OlogicDB.

OlogicDB s'installe de deux façons : en **serveur**, pour une équipe qui l'utilise depuis son navigateur (Docker ou service système), ou en **[application de bureau](#application-de-bureau)**, pour une personne sur son poste.

- [Avec Docker](#avec-docker)
- [Sans Docker](#sans-docker)
- [Premier démarrage](#premier-démarrage)
- [Accès réseau et HTTPS](#accès-réseau-et-https)
- [Authentification LDAP et Active Directory](#authentification-ldap-et-active-directory)
- [Authentification SSO (OpenID Connect)](#authentification-sso-openid-connect)
- [Rôles des comptes LDAP et SSO](#rôles-des-comptes-ldap-et-sso)
- [Assistant IA](#assistant-ia-facultatif)
- [Application de bureau](#application-de-bureau)
- [Sauvegarde, restauration, mise à jour](#sauvegarde-restauration-mise-à-jour)
- [Variables d'environnement](#variables-denvironnement)
- [Dépannage](#dépannage)

## Avec Docker

Il faut Docker et son module Compose. Depuis le dossier du projet :

```bash
docker compose up -d --build
docker compose logs ologicdb    # affiche le jeton d'installation
```

Ouvrez <http://localhost:3300> sur la machine elle-même.

Depuis le conteneur, `localhost` désigne le conteneur : pour joindre une base ou un annuaire installé sur la machine hôte, indiquez son adresse réseau.

Pour ouvrir des fichiers SQLite, placez-les dans `/data/sqlite` :

```bash
docker compose cp ventes.db ologicdb:/data/sqlite/
docker compose exec -u root ologicdb chown node:node /data/sqlite/ventes.db
```

## Sans Docker

Il faut Node.js 22 ou plus récent. Pour sauvegarder et restaurer des bases MongoDB depuis OlogicDB, installez en plus les [MongoDB Database Tools](https://www.mongodb.com/docs/database-tools/) (`mongodump`, `mongorestore`) ; l'image Docker les contient déjà. De même, pour PostgreSQL, installez `pg_dump` et `pg_restore` de la **même version majeure que le serveur**, et pour MySQL ou MariaDB le client MariaDB (`mariadb`, `mariadb-dump`) ou MySQL (`mysql`, `mysqldump`).

```bash
npm ci
npm run build
OLOGICDB_DATA_DIR=/var/lib/ologicdb npm start
```

Le jeton d'installation s'affiche dans la console. Par défaut l'application n'écoute que sur `127.0.0.1:3300`.

### Service systemd

Ce modèle suppose le code dans `/opt/ologicdb` et un utilisateur `ologicdb` sans privilèges.

```ini
# /etc/systemd/system/ologicdb.service
[Unit]
Description=OlogicDB
After=network-online.target
Wants=network-online.target

[Service]
User=ologicdb
WorkingDirectory=/opt/ologicdb
Environment=NODE_ENV=production
Environment=OLOGICDB_DATA_DIR=/var/lib/ologicdb
ExecStart=/usr/bin/node apps/server/dist/index.js
StateDirectory=ologicdb
StateDirectoryMode=0700
Restart=on-failure
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
```

```bash
systemctl daemon-reload
systemctl enable --now ologicdb
journalctl -u ologicdb          # jeton d'installation
```

## Premier démarrage

L'assistant demande :

1. **le jeton d'installation**, affiché dans les journaux ;
2. **le stockage de la configuration** : SQLite (un fichier dans le dossier de données) ou un serveur MongoDB. Ce choix ne se change pas ensuite ;
3. **le premier administrateur**, un compte local.

Créez ensuite un second administrateur local : OlogicDB n'a pas de procédure de récupération d'un mot de passe perdu.

Ajoutez vos connexions dans **Connexions**, et attribuez-les aux utilisateurs. Donnez à chaque connexion un compte de base aux droits limités à ce qui est nécessaire.

### Connexions Oracle

Saisissez le **nom de service** (par exemple `FREEPDB1`). Aucun client Oracle n'est à installer. Pour administrer le serveur et sauvegarder d'autres schémas que celui du compte, créez un compte dédié plutôt que d'utiliser `SYSTEM` :

```sql
create user ologicdb identified by "…";
grant create session, select any dictionary, alter system to ologicdb;
grant read, write on directory data_pump_dir to ologicdb;
grant create table, unlimited tablespace to ologicdb;  -- table de suivi de Data Pump
grant datapump_exp_full_database, datapump_imp_full_database to ologicdb;
-- Pour créer des schémas, des comptes et gérer leurs objets :
grant dba to ologicdb;
```

Une sauvegarde ou une restauration Oracle peut durer plusieurs minutes, même pour un petit schéma : derrière un proxy, portez son délai d'attente (`proxy_read_timeout` sous nginx) au-delà, sans quoi le navigateur affiche une erreur alors que l'opération continue sur le serveur.

Le rôle `dba` est très étendu : ne l'accordez que si OlogicDB doit administrer la base. Les fichiers de sauvegarde restent sur le serveur Oracle, dans le dossier désigné par le `DIRECTORY`.

## Accès réseau et HTTPS

N'exposez pas OlogicDB en HTTP sur le réseau : les mots de passe et le cookie de session circuleraient en clair. Placez devant lui un proxy HTTPS. Exemple avec nginx, installé sur la même machine :

```nginx
server {
    listen 443 ssl;
    server_name db.example.org;
    ssl_certificate     /etc/ssl/certs/db.example.org.pem;
    ssl_certificate_key /etc/ssl/private/db.example.org.key;

    client_max_body_size 32m;      # imports
    proxy_read_timeout   90s;      # requêtes longues

    location / {
        proxy_pass http://127.0.0.1:3300;
        proxy_set_header Host              $host;
        # Remplacer, et non compléter : le client ne doit pas pouvoir choisir son adresse.
        proxy_set_header X-Forwarded-For   $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

Définissez alors `OLOGICDB_SECURE_COOKIE=1` et `OLOGICDB_TRUST_PROXY=1` (dans `docker-compose.yml`, lignes à décommenter). La seconde permet de limiter les tentatives et de journaliser par adresse réelle : ne l'activez que derrière un proxy. Sa valeur est le nombre de proxys traversés : avec un second devant le premier (un CDN devant nginx, par exemple), mettez `2`.

## Authentification LDAP et Active Directory

Dans **Authentification**, activez LDAP, remplissez les champs, puis utilisez **Tester l'annuaire** avec l'identifiant d'une personne : le test affiche son DN et ses groupes, sans rien enregistrer.

| Champ | OpenLDAP | Active Directory |
|---|---|---|
| Adresse | `ldaps://ldap.example.org` | `ldaps://dc.example.local` |
| Compte de service | `cn=ologicdb,ou=services,dc=example,dc=org` | `CN=ologicdb,OU=Services,DC=example,DC=local` |
| Base de recherche | `ou=people,dc=example,dc=org` | `DC=example,DC=local` |
| Filtre utilisateur | `(uid={{username}})` | `(sAMAccountName={{username}})` |
| Base des groupes | `ou=groups,dc=example,dc=org` | vide |
| Filtre des groupes | `(uniqueMember={{dn}})` ou `(member={{dn}})` | vide |

- Utilisez un compte de service en lecture seule.
- Utilisez `ldaps://` ou StartTLS : sinon les mots de passe traversent le réseau en clair.
- Active Directory renseigne `memberOf` avec les groupes directs. Les groupes imbriqués ne sont pas suivis.
- Le filtre utilisateur doit désigner une seule personne, sinon la connexion est refusée.

Un identifiant qui correspond à un compte local est toujours vérifié localement, jamais auprès de l'annuaire. Les comptes sont rattachés par l'identifiant permanent de l'annuaire (`entryUUID` ou `objectGUID`) : déplacer ou renommer une personne ne crée pas de doublon.

La configuration est testée avec OpenLDAP. Les valeurs Active Directory sont les valeurs usuelles, non essayées contre un contrôleur de domaine.

## Authentification SSO (OpenID Connect)

1. Chez le fournisseur, créez un client de type « web » confidentiel avec le flux *authorization code*.
2. Déclarez l'URL de retour `https://db.example.org/api/auth/oidc/callback`.
3. Dans **Authentification**, activez le SSO, saisissez l'adresse de l'émetteur, l'identifiant et le secret du client, et l'**adresse publique** d'OlogicDB (ici `https://db.example.org`).
4. **Tester le fournisseur**, puis enregistrez.

Les utilisateurs doivent ouvrir OlogicDB à cette même adresse publique, sinon le retour échoue.

| Fournisseur | Adresse de l'émetteur | Groupes |
|---|---|---|
| Keycloak | `https://sso.example.org/realms/<royaume>` | ajoutez au client un *mapper* « Group Membership » nommé `groups`, sans chemin complet |
| Microsoft Entra ID | `https://login.microsoftonline.com/<locataire>/v2.0` | activez la revendication `groups` ; elle contient les identifiants des groupes, pas leurs noms |
| Dex | `https://sso.example.org/dex` | ajoutez la portée `groups` |

La configuration est testée avec Dex. Les indications pour Keycloak et Entra ID n'ont pas été essayées.

Avec un fournisseur ouvert à des personnes extérieures à votre organisation, limitez l'accès chez le fournisseur ou choisissez le rôle par défaut « Aucun accès » avec des groupes.

SAML n'est pas pris en charge.

## Rôles des comptes LDAP et SSO

Un compte est créé à la première connexion. Il n'a accès à **aucune connexion** tant qu'un administrateur ne lui en attribue pas (sauf s'il est administrateur).

- **Sans groupe indiqué** : le compte reçoit le rôle par défaut, modifiable ensuite dans **Utilisateurs**.
- **Avec des groupes** : le rôle est recalculé à chaque connexion. Une modification faite dans **Utilisateurs** est alors écrasée. Sans groupe correspondant, le rôle par défaut s'applique ; « Aucun accès » refuse la connexion.

Un groupe se désigne par son nom (`dba`) ou son DN complet.

À savoir :

- Retirer quelqu'un d'un groupe ou de l'annuaire prend effet à sa prochaine connexion, au plus tard 12 heures après (durée d'une session). Pour couper l'accès tout de suite, **désactivez** le compte dans Utilisateurs.
- Supprimer un compte externe ne l'empêche pas de revenir : désactivez-le.
- Désactiver LDAP ou le SSO ferme immédiatement les sessions correspondantes.
- Deux comptes ne peuvent pas porter le même identifiant. Un compte SSO dont le nom existe déjà (local ou LDAP) est refusé : supprimez ou renommez l'ancien côté source.

## Licence

Sans clé, OlogicDB est en édition Community. LDAP, SSO, le journal complet, la comparaison de structures, le diagramme, le plan d'exécution et l'assistant IA demandent une licence Pro (voir le [README](../README.md#éditions-et-licence)).

Saisissez la clé dans **Menu → Licence** : elle est vérifiée sans connexion à Internet. Sur cette page figure aussi l'identifiant de l'installation, à fournir pour recevoir une licence en ligne.

OlogicDB s'annonce à `https://licensing.ordilogic.ca` au démarrage puis chaque jour (détail des données dans le README). Le pare-feu peut bloquer cette adresse sans effet sur une licence saisie à la main, et `OLOGICDB_LICENSING=off` supprime l'envoi.

## Assistant IA (facultatif)

1. Onglet **Assistant IA** : choisissez le fournisseur.
   - **Claude** : créez une clé d'API sur la [console Anthropic](https://platform.claude.com/) et saisissez-la. L'adresse reste vide. Le modèle par défaut, `claude-opus-5-6`, exige une conservation des données de 30 jours (sinon : `claude-opus-5-5`).
   - **Serveur compatible OpenAI** : adresse avec le chemin de version (`http://serveur:11434/v1` pour Ollama), nom du modèle, clé si le serveur en demande une. Avec Docker, `localhost` désigne le conteneur : indiquez l'adresse réelle du serveur.
2. **Tester**, puis **Enregistrer**. Le test envoie une courte demande, qui peut être facturée.
3. Onglet **Connexions** : cochez « Proposer l'assistant IA sur cette connexion » pour chaque connexion concernée.

Le serveur OlogicDB doit pouvoir joindre le fournisseur (pour Claude : `https://api.anthropic.com`). Seuls la question et le schéma (noms et types) sont envoyés ; vérifiez que cela convient à vos règles de confidentialité. Chaque adresse est limitée à 20 demandes par minute.

## Application de bureau

L'application de bureau contient son propre serveur : ni Docker, ni service, ni Node ne sont nécessaires sur le poste qui l'utilise. Elle n'est accessible que depuis ce poste et demande toujours un identifiant. Sa configuration est distincte de celle d'un serveur OlogicDB.

### Construire les paquets

Les paquets se construisent depuis le code source, avec Node 22 ou plus récent, **sur le système visé** :

```bash
npm ci
npm run desktop:dist
```

Le résultat est dans `apps/desktop/dist/release`. La première construction télécharge Electron (connexion à Internet nécessaire).

| Système | Fichier | État |
|---|---|---|
| Linux x64 | `OlogicDB-<version>-x86_64.AppImage` | testé |
| Windows x64 | `…-windows-x64.exe` (installateur) et `…-windows-x64.zip` | **non essayé** |
| macOS | `.dmg` | **non essayé** |

Les paquets ne sont pas signés : Windows et macOS affichent un avertissement, ou bloquent l'ouverture tant que vous ne l'avez pas autorisée.

### Installer et lancer

- **Linux** : rendez le fichier exécutable, puis lancez-le.

  ```bash
  chmod +x OlogicDB-*.AppImage
  ./OlogicDB-*.AppImage
  ```

  Il faut un environnement graphique avec GTK 3. Si le message parle de FUSE, installez la bibliothèque `libfuse2` de votre distribution, ou ajoutez l'option `--appimage-extract-and-run`.
- **Windows** : exécutez l'installateur, ou décompressez l'archive et lancez `ologicdb.exe`.
- **macOS** : ouvrez le `.dmg` et glissez OlogicDB dans Applications.

Pour l'essayer depuis les sources sans créer de paquet : `npm ci && npm run desktop`.

### Premier démarrage

Créez le compte administrateur et choisissez le stockage de la configuration (SQLite ou MongoDB). Aucun jeton d'installation n'est demandé. Ajoutez ensuite vos connexions, comme avec le serveur.

Pour SQLite, vous pouvez ouvrir les fichiers de votre dossier personnel en saisissant leur chemin complet.

### Données et sauvegarde

| Système | Données | Journal du serveur |
|---|---|---|
| Linux | `~/.config/OlogicDB/data` | `~/.config/OlogicDB/logs/server.log` |
| Windows | `%APPDATA%\OlogicDB\data` | `%APPDATA%\OlogicDB\logs\server.log` |
| macOS | `~/Library/Application Support/OlogicDB/data` | `~/Library/Logs/OlogicDB/server.log` |

Le dossier `data` contient la clé maître (`secret.key`) dans un simple fichier : protégez votre session et vos sauvegardes. Pour sauvegarder, quittez l'application et copiez ce dossier (avec un stockage MongoDB, sauvegardez aussi la base). Pour mettre à jour, remplacez l'application : les données restent en place.

### Réglages par variables d'environnement

Ils sont facultatifs et se définissent avant le lancement.

| Variable | Défaut | Rôle |
|---|---|---|
| `OLOGICDB_DESKTOP_PORT` | `3301` | port local ; s'il est occupé, un port libre est choisi |
| `OLOGICDB_DATA_DIR` | voir ci-dessus | autre dossier de données |
| `OLOGICDB_SQLITE_DIRS` | `<data>/sqlite` et votre dossier personnel | dossiers SQLite autorisés, qui **remplacent** ce défaut ; séparés par `:` (`;` sous Windows) |
| `NODE_EXTRA_CA_CERTS` | aucun | autorité de certification privée (LDAPS, SSO) |
| `OLOGICDB_MONGO_TOOLS` | PATH | dossier de `mongodump` et `mongorestore`, non fournis avec l'application |
| `OLOGICDB_SQL_TOOLS` | PATH | dossier de `pg_dump`, `pg_restore` et des clients MariaDB ou MySQL, non fournis avec l'application |

Pour le SSO, déclarez l'URL de retour `http://127.0.0.1:3301/api/auth/oidc/callback` chez le fournisseur ; elle ne fonctionne que si le port 3301 est libre. Le SSO n'a pas été essayé dans l'application de bureau. Si la page du fournisseur reste affichée, **Affichage › Revenir à l'application** (`Ctrl+Maj+H`, `Cmd+Maj+H` sur macOS).

## Sauvegarde, restauration, mise à jour

Le dossier de données contient la clé maître (`secret.key`), l'emplacement de la configuration et, avec SQLite, la configuration elle-même. **Sans la clé maître, les mots de passe et secrets enregistrés sont perdus.** La sauvegarde est donc sensible : protégez-la.

```bash
# Docker
docker compose stop
docker compose cp ologicdb:/data ./sauvegarde-ologicdb
docker compose start
```

Sans Docker, arrêtez le service puis copiez le dossier de données. Avec un stockage MongoDB, sauvegardez aussi la base (`mongodump`).

Pour restaurer, arrêtez l'application, remettez le dossier en place (et la base MongoDB), puis redémarrez.

Vous pouvez conserver la clé maître hors du dossier avec `OLOGICDB_SECRET`, à définir **avant** l'installation (`openssl rand -base64 32`).

Mise à jour : sauvegardez, récupérez la nouvelle version, puis `docker compose up -d --build`, ou `npm ci && npm run build` et redémarrage du service.

## Variables d'environnement

| Variable | Défaut | Rôle |
|---|---|---|
| `HOST`, `PORT` | `127.0.0.1`, `3300` | adresse d'écoute (`0.0.0.0` dans l'image Docker) |
| `OLOGICDB_DATA_DIR` | `./data` | configuration et clé maître |
| `OLOGICDB_SECRET` | fichier `secret.key` | clé maître, 32 octets en base64 |
| `OLOGICDB_SQLITE_DIRS` | `<data>/sqlite` | dossiers dont les fichiers SQLite peuvent être ouverts, séparés par `:` |
| `OLOGICDB_SECURE_COOKIE` | désactivé | `1` : cookie réservé à HTTPS |
| `OLOGICDB_TRUST_PROXY` | désactivé | nombre de proxys placés devant OlogicDB (`1` en général), pour lire l'adresse réelle dans leurs en-têtes |
| `OLOGICDB_MONGO_TOOLS` | PATH | dossier de `mongodump` et `mongorestore` |
| `OLOGICDB_SQL_TOOLS` | PATH | dossier de `pg_dump`, `pg_restore` et des clients MariaDB ou MySQL |
| `OLOGICDB_SETUP_TOKEN` | aléatoire | jeton d'installation imposé |
| `OLOGICDB_LICENSING` | activé | `off` : aucun envoi au service de licences |
| `NODE_EXTRA_CA_CERTS` | aucun | autorité de certification privée (LDAPS, SSO) |

## Dépannage

| Symptôme | À vérifier |
|---|---|
| « L'annuaire LDAP ne répond pas » | adresse, pare-feu, certificat ; le détail est dans les journaux du serveur |
| « La connexion SSO a échoué » | URL de retour déclarée, adresse publique, secret, horloge des deux serveurs ; voir les journaux |
| Certificat refusé (LDAPS ou SSO) | fournissez l'autorité avec `NODE_EXTRA_CA_CERTS` plutôt que de désactiver la vérification |
| Jeton d'installation introuvable | il change à chaque démarrage tant que l'installation n'est pas faite |
| Connexion MySQL 8 refusée pour un compte neuf | activez TLS sur la connexion |
| Oracle : `ORA-12514` | le nom de service (`lsnrctl services` sur le serveur) |
| Oracle : sauvegarde en échec | droits sur le `DIRECTORY` et sur `utl_file` ; le détail est repris du journal Data Pump, à côté du fichier |
| « Le fournisseur d'IA n'a pas répondu correctement » | le bouton **Tester** de l'onglet Assistant IA affiche la cause (clé, modèle, adresse) ; voir aussi les journaux |

Les connexions, les échecs et les changements de comptes, de connexions et de réglages sont dans **Journal › Accès et configuration**.
