# OlogicDB

Gestion de bases de données PostgreSQL, MySQL, MariaDB, Microsoft SQL Server, Oracle, SQLite et MongoDB, depuis un navigateur.

## État actuel

Disponible :

- assistant d'installation, configuration stockée dans SQLite ou MongoDB ;
- login local, LDAP / Active Directory et SSO (OpenID Connect), rôles (administrateur, éditeur, lecteur), accès attribué connexion par connexion ;
- gestionnaire de connexions (mots de passe chiffrés), test de connexion ;
- explorateur bases → schémas → tables/collections → colonnes, index, clés ; pour MongoDB, arbre propre aux collections, vues et buckets GridFS ;
- page de chaque serveur et de chaque base, ouverte d'un clic dans l'explorateur ;
- navigateur de données : pagination, tri, filtres, ajout, modification et suppression de lignes et de documents, export CSV et JSON ;
- éditeur de requêtes SQL et MongoDB avec autocomplétion, interruption, historique et requêtes enregistrées ;
- constructeur visuel : jointures, filtres, tri, agrégats ;
- générateur de rapports : données de plusieurs bases et moteurs, groupes, sous-totaux, graphiques, impression et PDF ;
- diagramme des relations d'une base SQL, comparaison des structures de deux bases, plan d'exécution estimé ;
- sauvegarde et restauration des bases SQL et MongoDB ;
- administration : bases, tables et collections, colonnes, index, vues, comptes des bases, import CSV et JSON ;
- journal des écritures, exportations, imports, changements de structure, requêtes saisies, connexions et changements de configuration (administrateurs) ;
- assistant IA facultatif, qui propose une requête à partir d'une question ;
- application de bureau (Electron), autonome ;
- interface français / anglais, thèmes clair, sombre et système.

**[Guide d'installation](docs/installation.md)** : Docker ou service système, HTTPS, LDAP, SSO, sauvegarde.

## Rôles

| Rôle | Droits sur les connexions attribuées |
|---|---|
| Lecteur | consulter, exporter, utiliser le constructeur, agréger sans écrire et sauvegarder une base (MongoDB) ; saisir des requêtes seulement avec un compte en lecture seule |
| Éditeur | en plus, ajouter, modifier, supprimer et importer des données, modifier la structure (tables, colonnes, index, vues), saisir des requêtes |
| Administrateur | tout, sur toutes les connexions, plus la création et la suppression de bases, les comptes des bases, la restauration d'une base (MongoDB), les utilisateurs d'OlogicDB et le journal |

Ces droits s'appliquent dans OlogicDB. Pour une protection garantie par la base elle-même, donnez à la connexion un compte aux droits limités.

## Éditions et licence

| | Community (gratuite) | Pro (99 $ CA, achat unique, par installation) |
|---|---|---|
| Utilisateurs, connexions, les sept moteurs, données, requêtes, constructeur, import et export, sauvegarde, administration | oui | oui |
| Connexion LDAP / Active Directory et SSO | non | oui |
| Journal | 7 derniers jours affichés (tout reste enregistré) | complet |
| Comparaison de structures, diagramme, plan d'exécution | non | oui |
| Rapports sur une seule base | oui | oui |
| Rapports reliant plusieurs bases ou connexions | non | oui |
| Assistant IA | non | oui |
| Mises à jour et support par courriel | — | 12 mois inclus |

**Acheter Pro :** <https://www.ordilogic.ca>. Indiquez l'identifiant de votre installation, affiché dans Menu → Licence, pour recevoir la licence directement dans OlogicDB.

Les versions publiées pendant les 12 mois restent Pro à vie ; une version plus récente repasse en Community tant que la licence n'est pas renouvelée.

Un administrateur saisit la clé dans **Menu → Licence**. Elle est vérifiée sur place, **sans connexion à Internet**.

**Mise à jour depuis la 0.4 :** les fonctions marquées « non » ci-dessus demandent désormais une licence. Sans elle, les comptes LDAP et SSO ne peuvent plus se connecter ; gardez un administrateur local.

### Données envoyées

Au démarrage puis chaque jour, OlogicDB envoie à `https://licensing.ordilogic.ca` :

- l'identifiant aléatoire de l'installation, la version et le type d'installation (Docker, service, bureau) ;
- le matériel : processeur, mémoire, système ;
- la clé de licence, le cas échéant ;
- le nombre d'utilisateurs et de connexions, et les moteurs utilisés.

Aucun nom, adresse de serveur, courriel ni donnée de vos bases. Le service voit l'adresse IP publique de la connexion. Une clé attribuée en ligne à l'installation est reçue en retour et activée. `OLOGICDB_LICENSING=off` coupe ces envois ; la saisie manuelle de la clé reste possible.

### Licence du code

Le code est distribué sous [Elastic License 2.0](LICENSE) : usage et modification libres, mais il est interdit de contourner la clé de licence ou d'offrir OlogicDB comme service hébergé à des tiers.

## Requêtes saisies

Une requête s'exécute avec **tous les droits du compte de base** de la connexion : un éditeur peut donc faire tout ce que ce compte permet, au-delà de la base affichée.

- **Lecteurs** : renseignez le « compte en lecture seule » de la connexion pour qu'ils puissent saisir des requêtes. OlogicDB n'analyse pas le SQL : c'est la base qui refuse les écritures, vérifiez donc les droits de ce compte. Pour SQLite, le fichier est ouvert en lecture seule, sans compte à créer.
- **SQLite** : `ATTACH`, `DETACH`, `VACUUM` et les transactions sont refusés.
- **MongoDB** : JSON uniquement, par exemple `{"collection": "clients", "find": {"ville": "Lyon"}, "sort": {"nom": 1}}`, `{"collection": "…", "aggregate": […]}` ou `{"command": {…}}`.
- **PostgreSQL et MSSQL** acceptent plusieurs instructions à la fois ; MySQL, MariaDB, Oracle et SQLite une seule (sous Oracle, un bloc PL/SQL en est une).
- **Oracle** : dans l'éditeur, les dates sont données à la milliseconde, et celles qui portent un fuseau sont converties en temps universel ; convertissez avec `to_char` si la valeur exacte compte.
- Une requête est interrompue au bout de 60 secondes. Le résultat est limité à 100, 1 000 ou 10 000 lignes.
- **MSSQL** : dans l'éditeur, les grands décimaux perdent en précision et les dates sont arrondies à la milliseconde ; convertissez en `nvarchar` si la valeur exacte compte.

## Administration

Dans l'explorateur, cliquer une **connexion** ouvre la page du serveur : ses bases avec leurs tailles et, pour les administrateurs, les informations du serveur, les requêtes en cours (à interrompre au besoin) et les comptes. Cliquer une **base** ouvre la liste de ses tables et de ses vues, avec leurs tailles. SQLite n'a pas de serveur : sa connexion mène directement à la page de la base.

Une valeur que le compte de la connexion n'a pas le droit de lire s'affiche « — » ; sous SQL Server, la liste des requêtes en cours demande `VIEW SERVER STATE`. Le nombre de lignes est l'estimation du moteur, sauf sous SQLite, qui les compte et ne donne pas de tailles par table. SQL Server ne sait pas interrompre une requête seule : la session est fermée.

L'onglet **Structure** d'une table porte les actions sur ses colonnes et ses index (MongoDB : onglet **Index** des collections). Le bouton 🛠 d'une base dans l'explorateur ouvre la création de tables et de vues, et, pour les administrateurs, la gestion des bases et des comptes. L'import se fait depuis la grille de données.

Chaque opération affiche les instructions exactes avant de les exécuter (mots de passe masqués). Supprimer ou vider demande de retaper le nom, et le journal garde les instructions. Une base supprimée ne se récupère que par une sauvegarde.

| | PostgreSQL, MySQL, MariaDB, MSSQL, Oracle | SQLite | MongoDB |
|---|---|---|---|
| Tables ou collections, index, vues | oui | oui | oui |
| Ajouter, renommer, supprimer une colonne | oui | oui | sans objet |
| Modifier le type, la nullité ou la valeur par défaut | oui | non | sans objet |
| Créer, supprimer une base | oui | non | oui |
| Comptes et droits | oui | sans objet | oui |

- **Import** : CSV avec ligne d'en-tête (champ vide non cité = `NULL`) ou tableau JSON ; 100 000 lignes et 10 Mo au plus. En SQL tout est annulé à la première erreur (sauf tables MySQL non transactionnelles) ; sous MongoDB les documents déjà insérés restent. Sous PostgreSQL, importer des identifiants explicites n'avance pas la séquence.
- **MySQL et MariaDB** valident chaque instruction de structure : une opération en plusieurs étapes n'est pas annulable.
- **MySQL 8 sans TLS** : la première authentification d'un compte `caching_sha2_password` est refusée par le pilote. Activez TLS sur la connexion, notamment pour un compte en lecture seule fraîchement créé.
- **Droits** : les niveaux « lecture », « lecture et écriture » et « tous les droits » portent sur la base affichée. Sous PostgreSQL ils couvrent les schémas existants et les tables que créera ensuite le compte de la connexion.
- Les clés étrangères et les schémas se gèrent dans l'éditeur de requêtes.

## Oracle

- **Versions** : 19c et plus, sans client Oracle à installer (mode « Thin » du pilote). Testé seulement sur Oracle Database Free 23.26.
- **Connexion** : hôte, port (1521) et **nom de service**. La connexion `SYSDBA` n'est pas prise en charge. TLS : le certificat du serveur doit être reconnu ; décocher « Vérifier le certificat » n'ignore que le nom.
- **Une « base » est un schéma** : l'explorateur montre les schémas non fournis par Oracle. Créer une base crée un compte sans mot de passe (il ne peut pas se connecter) avec `unlimited tablespace` ; la supprimer fait `drop user … cascade`.
- **Noms** : un nom de schéma ou de compte saisi en minuscules est mis en majuscules ; les tables et colonnes gardent la casse saisie, à citer ensuite entre guillemets dans les requêtes. Un compte en casse mixte se saisit entre guillemets à la connexion.
- **Droits** (lecture, écriture, tous) : accordés objet par objet sur ce qui existe. **Les tables créées ensuite ne sont pas couvertes** : accordez à nouveau le niveau voulu.
- **Droits du compte de la connexion** : un compte ordinaire consulte et modifie ses propres objets. Les tailles, l'état du serveur et les requêtes en cours demandent la lecture des vues `DBA_*` et `V$*` (`select any dictionary`), leur interruption `alter system`, et la création de schémas et de comptes un rôle d'administration. Sans le droit, la valeur s'affiche « — ».

## Bases SQL

- **Diagramme** (page d'une base, ou menu 🛠) : tables, colonnes et flèches des clés étrangères ; clé primaire en gras, clés étrangères en couleur. Déplacement à la souris, zoom à la molette, clic sur une table pour l'ouvrir, export en SVG. 300 tables au plus ; les vues et les références vers une autre base ne sont pas dessinées.
- **Comparaison** (mêmes accès) : deux bases du même moteur (MySQL et MariaDB comparables entre eux), sur une ou deux connexions. Tables, colonnes (type, nullité, valeur par défaut), index, clés et présence des vues ; index et clés sont comparés par colonnes, pas par nom. Le script proposé crée ce qui manque à la cible, **rien n'est exécuté** : relisez-le dans l'éditeur. Les éléments en trop ou différents n'y figurent qu'en commentaire. MySQL, MariaDB et SQLite n'exécutent qu'une instruction à la fois (sélectionnez-la puis Ctrl+Entrée). Non comparés : contraintes `check`, définitions des vues, déclencheurs, procédures, classements, ordre et condition des index.
- **Plan d'exécution** (bouton **Plan** de l'éditeur, mêmes droits que la saisie) : plan **estimé** d'une instruction `SELECT`, `WITH`, `INSERT`, `UPDATE`, `DELETE` ou `REPLACE`, sélectionnée ou seule dans l'éditeur ; les parcours complets sont signalés. La requête n'est pas exécutée (le moteur peut toutefois évaluer des expressions constantes pour planifier). SQL Server demande le droit `SHOWPLAN`.

## Rapports

Page **Rapports** du menu, ouverte à tous les rôles, sur les connexions attribuées. L'assistant guide le choix des tables ou collections, les liens entre elles (proposés d'après les clés étrangères, puis d'après les noms de colonnes), les colonnes et filtres, jusqu'à trois niveaux de groupe (dates par jour, mois, trimestre ou année), les calculs (somme, nombre, nombre distinct, moyenne, minimum, maximum) et la mise en page (Lettre ou A4, graphique facultatif).

- **Comment** : OlogicDB lit chaque source, filtrée par son moteur, puis fait lui-même les liens et les calculs. On peut ainsi relier, par exemple, une table PostgreSQL à une collection MongoDB. Les sommes et moyennes décimales sont exactes.
- **Limites** : 100 000 lignes par source après filtres, 200 000 après les liens, 10 000 lignes de détail et 10 000 groupes. Au-delà, le rapport est refusé avec la raison, jamais coupé.
- **Liens** : les nombres sont comparés par valeur (`5` = `5.00`), le texte exactement (`007` ≠ `7`), `NULL` ne correspond à rien. Filtrer une source jointe ne garde que les lignes qui ont une correspondance, sauf avec « est nul ».
- **PDF** : bouton **Imprimer / PDF**, puis « Enregistrer au format PDF » dans la fenêtre d'impression. Les numéros de page dépendent du navigateur (Chrome et Edge récents).
- **Enregistrement** : le rapport (pas les données) est privé à son auteur. Les droits sur chaque connexion sont revérifiés à chaque exécution, et chaque exécution est inscrite au journal.

## Sauvegarde et restauration SQL

Sur la page d'une base. La sauvegarde en fichier est ouverte à tous ceux qui ont la connexion ; la restauration est réservée aux administrateurs. Elle est refusée si la base contient des tables, sauf avec « remplacer » (nom à retaper). Les bases système sont exclues. Les deux opérations sont inscrites au journal.

| Moteur | Fichier | Restauration |
|---|---|---|
| PostgreSQL | `pg_dump`, format « custom » (`.dump`) | dans une base existante, tout ou rien ; « remplacer » ne supprime que les objets présents dans la sauvegarde ; propriétaires et droits non repris |
| MySQL, MariaDB | SQL (`.sql`), routines et déclencheurs compris, **pas les événements** | dans une base existante ; arrêt à la première erreur sans retour arrière |
| SQLite | copie de la base (`.db`) | le fichier de la connexion est entièrement remplacé |
| SQL Server | `.bak` **sur le disque du serveur SQL**, jamais téléchargé ; administrateurs seulement | crée la base si besoin ; « remplacer » ferme ses sessions |
| Oracle | Data Pump (`.dmp`) d'un schéma, **dans un `DIRECTORY` du serveur** (`DATA_PUMP_DIR:fichier.dmp`) ; administrateurs seulement | crée le schéma si besoin, y compris sous un autre nom ; « remplacer » supprime d'abord ses objets, le compte reste ; si l'import échoue, les données supprimées sont perdues : sauvegardez d'abord le schéma |

- **Outils** : l'image Docker contient les clients PostgreSQL 14 à 18 et le client MariaDB (aussi utilisé pour MySQL). Ailleurs, installez-les sur le serveur OlogicDB (PATH, ou dossier `OLOGICDB_SQL_TOOLS`), sans quoi les boutons sont absents. Pour PostgreSQL, prenez la **même version majeure que le serveur** : un `pg_restore` 17 ou plus récent échoue sur un serveur 16 ou plus ancien. SQLite, SQL Server et Oracle n'ont besoin d'aucun outil. **Oracle** : le compte de la connexion doit avoir `read, write` sur le `DIRECTORY`, pouvoir créer une table (suivi de Data Pump), et `datapump_exp_full_database` / `datapump_imp_full_database` pour un autre schéma que le sien.
- Un fichier restauré contient des instructions exécutées avec les droits du compte de la connexion : ne restaurez que des sauvegardes dont vous connaissez l'origine.
- Une restauration est interrompue au bout de 30 minutes.

## MongoDB

- **Connexion** : par hôte et identifiants, par formulaire guidé (serveur seul, jeu de répliques, SRV/Atlas, cluster ; authentification, TLS et options), ou par URI brute. Une URI aux options inconnues du formulaire reste en saisie brute. L'URI est chiffrée et n'est réaffichée qu'avec le mot de passe masqué ; la modifier par le formulaire demande de retaper le mot de passe. Les clients sont réutilisés puis fermés après 5 minutes d'inactivité.
- **Arbre** : les vues sont rangées sous leur source ; `X.files` et `X.chunks` forment un bucket ; les collections `system.*` et `_trash_*` sont masquées par défaut. Le filtre porte sur les noms des bases, collections et vues. Le dépliage est mémorisé par connexion, dans le navigateur.
- **Bases et collections** : cliquer une connexion liste les bases ; cliquer une base liste ses collections avec leurs tailles (300 au plus pour les statistiques).
- **Documents** : affichage en tableau, arbre ou JSON ; colonnes masquables, déplaçables, redimensionnables et « à plat » ; tri sur plusieurs colonnes (Maj+clic). Le filtre se saisit en lignes ou en JSON. Sans filtre et trié par `_id`, les pages suivantes sont lues à partir du dernier document, sans recompter depuis le début.
- **Modifier les documents** (éditeurs) : saisie en JSON avec insertion d'un ObjectId ou d'une date, duplication, et clic droit sur un champ pour le copier, le modifier (`$set`) ou le retirer (`$unset`). La sélection de plusieurs documents (500 au plus) permet de les supprimer ou d'y changer un champ.
- **Changer un `_id`** recrée le document, après confirmation : en transaction sur un jeu de répliques ou un cluster ; sur un serveur seul, par suppression puis insertion, l'ancien document étant remis en place si l'insertion échoue.
- **Collections et vues** : création depuis la page d'une base ; le pipeline et la source d'une vue se modifient dans son onglet **Infos**.
- **Index** : liste, création (un ou plusieurs champs, unique, sparse, expiration TTL, options en JSON) et suppression, sauf `_id_`.
- **Agrégation** : pipeline en JSON, résultats en tableau, arbre ou JSON (100, 1 000 ou 10 000 au plus), historique et favoris. Une étape `$out` ou `$merge` écrit dans la base : elle demande confirmation. Les exécutions sont inscrites au journal.
- **Garde-fous**, vérifiés par le serveur à toute profondeur, dans les filtres, les agrégations, les vues et l'éditeur de requêtes : `$where`, `$function`, `$accumulator` (et `mapReduce`) sont réservés aux administrateurs ; `$out` et `$merge` sont refusés aux lecteurs, et dans le pipeline d'une vue à tous. Les bases `admin`, `local` et `config` ne peuvent pas être supprimées. Un éditeur garde les commandes brutes : la protection stricte reste celle du compte MongoDB de la connexion.
- **Formulaire typé** : un document se saisit aussi champ par champ, avec son type ; le `$jsonSchema` de la collection propose les champs et les valeurs.
- **En lot** (éditeurs) : modifier ou supprimer la sélection ou tous les documents d'un filtre. Un aperçu annonce le nombre et cinq exemples ; la tâche se suit et s'annule, et elle est refusée si le nombre a changé. Tout supprimer demande de retaper le nom. La tâche vit en mémoire : un redémarrage du serveur l'interrompt, sans annuler ce qui est fait.
- **Export et import** : tout le résultat filtré en JSON, NDJSON ou CSV, envoyé en flux. Import JSON, NDJSON ou CSV avec aperçu et rapport par document (100 000 documents et 10 Mo au plus).
- **Explain** : parcours complet ou index utilisé, documents et clés lus, tri en mémoire, et index proposé (égalité, tri, plage).
- **Agrégation visuelle** : étapes à activer, déplacer et prévisualiser. L'aperçu n'exécute jamais `$out` ni `$merge`.
- **Historique et favoris** des filtres et des pipelines. L'historique garde au plus 50 entrées par collection, dans la limite commune de 100 par utilisateur et par connexion.
- **Schéma** : types et présence des champs sur 1 000 documents, valeurs les plus fréquentes, ouvertes en filtre d'un clic.
- **Validation** : règle `$jsonSchema` en lignes ou en JSON, proposée d'après un échantillon et testée sur les documents existants avant d'être enregistrée.
- **Collections** plafonnées, séries temporelles et buckets GridFS à la création ; compactage (un jeu de répliques peut le refuser sur son primaire).
- **GridFS** : envoi (glisser-déposer), recherche, téléchargement, nom et métadonnées, suppression, morceaux orphelins de plus d'une heure. Aperçu des images, PDF, sons, vidéos et textes jusqu'à 2 Mo ; HTML et SVG ne sont montrés que comme du texte.
- **Corbeille** (par collection, à activer dans son onglet **Corbeille**) : les documents supprimés depuis les écrans (un par un, en sélection ou par filtre) sont copiés dans `_trash_<collection>` avant d'être supprimés. Rétention en jours (0 : illimitée), appliquée par un index TTL ; réglages dans `_trash_config`. Restauration sans jamais écraser un `_id` repris, purge, vidage. **N'y passent pas** : vider ou supprimer la collection, les suppressions de l'éditeur de requêtes ou d'un autre programme, et les fichiers GridFS. Pas de corbeille pour les vues et les séries temporelles. Avec la corbeille, les suppressions sont plus lentes, et un document proche de 16 Mo ne peut pas être copié, donc pas supprimé.
- **Sauvegarde et restauration** (page d'une base) : archive `mongodump --archive`, gzip au choix, par les outils officiels. Sauvegarde ouverte aux lecteurs ; restauration réservée aux administrateurs, vers la même base ou une autre, refusée si une collection existe déjà sauf remplacement explicite (les collections de l'archive sont alors supprimées, les autres restent). L'archive doit contenir une seule base ; `admin`, `local` et `config` sont exclues. La sauvegarde n'est pas un instantané : ce qui est écrit pendant qu'elle se fait peut n'y figurer qu'en partie. L'image Docker contient les outils ; ailleurs, installez les [MongoDB Database Tools](https://www.mongodb.com/docs/database-tools/) sur le serveur OlogicDB (PATH ou `OLOGICDB_MONGO_TOOLS`), sans quoi ces boutons n'apparaissent pas.
- **Serveur** (administrateurs) : état en temps réel, opérations en cours et leur arrêt, comptes, rôles et privilèges, console `runCommand`.
- Un document de plus d'un million de caractères est abrégé et ne peut pas être modifié.
- **Compte aux droits limités** à certaines collections : MongoDB ne donne que leurs noms, les vues restent alors à la racine.

## Assistant IA

Désactivé par défaut. Un administrateur l'active dans l'onglet **Assistant IA**, puis connexion par connexion. Il apparaît alors dans l'éditeur de requêtes pour les utilisateurs qui peuvent saisir des requêtes.

- **Envoyé au fournisseur** : la question, le moteur, le nom de la base, les noms et types des tables et colonnes. Jamais de lignes. MongoDB : les champs sont déduits d'un échantillon de 20 documents par collection (50 collections au plus). Ces noms peuvent eux-mêmes être sensibles : « Voir ce qui est envoyé » montre le texte exact.
- **Rien n'est exécuté** : la requête proposée va dans l'éditeur (Ctrl+Z rétablit le texte précédent). Relisez-la : un modèle peut se tromper.
- **Fournisseurs** : Claude (API Anthropic, clé requise, modèle `claude-opus-5-6` par défaut) ou tout serveur compatible OpenAI, par exemple Ollama sur votre réseau (`http://localhost:11434/v1`), auquel cas le schéma peut ne pas sortir de chez vous.
- **Claude** : la demande est facturée sur votre compte. Le modèle par défaut exige une conservation des données de 30 jours ; si votre organisation n'en conserve aucune, choisissez `claude-opus-5-5`. Pour les modèles récents, si les filtres de sécurité refusent une demande, l'API la confie automatiquement à un autre modèle (`fallbacks`), facturé à son propre tarif.

Les questions posées sont inscrites au journal. La clé d'API est chiffrée comme les mots de passe des connexions, et il faut la ressaisir si l'adresse ou le fournisseur change.

## Limites de l'édition

- Une ligne n'est modifiable que si la table a une clé primaire ou une contrainte d'unicité sur des colonnes non nulles.
- Les documents et lignes d'une vue sont en lecture seule.
- Les colonnes binaires et géométriques, ainsi que les textes de plus de 20 000 caractères, ne sont pas modifiables.
- MongoDB : les documents sont en Extended JSON. Un nombre ordinaire est un entier 32 bits ou un réel ; les autres types gardent leur enveloppe (`{"$numberLong": "…"}`, `{"$numberDecimal": "…"}`, `{"$numberDouble": "2.0"}`…). Un entier au-delà de 2^53 écrit sans enveloppe est refusé.
- En SQL, une modification remplace les colonnes saisies même si quelqu'un d'autre les a changées entre-temps ; MongoDB signale le conflit.
- Un export est limité à 100 000 lignes.

## Démarrer avec Docker

```bash
docker compose up -d --build
docker compose logs ologicdb   # affiche le jeton d'installation
```

Ouvrez <http://localhost:3300> et saisissez le jeton. Le port n'est publié que sur la machine locale : pour un accès réseau, placez un proxy HTTPS devant l'application et activez les variables commentées dans `docker-compose.yml`.

Depuis le conteneur, `localhost` désigne le conteneur lui-même : indiquez l'adresse réelle du serveur de base de données.

## Application de bureau

La même application, avec son serveur intégré : rien d'autre à installer. Elle n'écoute que sur la machine (`127.0.0.1:3301`, ou un port libre s'il est pris) et demande toujours un identifiant.

```bash
npm install
npm run desktop        # lancer depuis les sources (télécharge Electron la première fois)
npm run desktop:dist   # installateurs pour le système courant, dans apps/desktop/dist/release
```

| Système | Produit | État |
|---|---|---|
| Linux x64 | AppImage | construit et testé |
| Windows x64 | installateur et archive `.zip` | archive construite sous Linux, **jamais lancée** ; l'installateur se construit sous Windows |
| macOS | `.dmg` | à construire sur un Mac, **non essayé** |

- Les paquets ne sont pas signés : Windows et macOS affichent un avertissement.
- **Données** : dans le profil de l'utilisateur (`~/.config/OlogicDB`, `%APPDATA%\OlogicDB`, `~/Library/Application Support/OlogicDB`), sous-dossier `data`. La clé maître y est un simple fichier : protégez votre session et vos sauvegardes.
- **SQLite** : les fichiers de votre dossier personnel peuvent être ouverts (chemin complet à saisir). Pour d'autres dossiers, définissez `OLOGICDB_SQLITE_DIRS`, qui remplace ce réglage.
- **SSO** : l'URL de retour à déclarer est `http://127.0.0.1:3301/api/auth/oidc/callback`. Non essayé dans l'application de bureau.
- La version de bureau ne partage pas sa configuration avec un serveur OlogicDB.
- Le journal du serveur (avertissements et erreurs) est dans `logs/server.log`, à côté des données.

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
| `npm run test:db:up` puis `npm run test:integration` | les sept moteurs (MongoDB seul et en jeu de répliques), OpenLDAP et Dex, dans des conteneurs jetables (prévoir 5 Go de mémoire libre et l'image Oracle Free, environ 5 Go) |
| `OLOGICDB_MONGO_TOOLS=/dossier` devant ces tests | où trouver `mongodump` et `mongorestore` s'ils ne sont pas dans le PATH ; sans eux, les tests de sauvegarde sont sautés |
| `npm run test:db:down` | supprime ces conteneurs |
| `npm run test:e2e` | parcours dans Chromium (`npx playwright install chromium` au préalable) |
| `npm run test:e2e:integration` | idem, avec MongoDB, LDAP et SSO (conteneurs de test démarrés) |
| `npm run build && npm start` | version de production |
| `npm run test:desktop` | empaquette l'application de bureau et la teste (sans écran : sous Xvfb, avec GTK 3 installé) |

## Variables d'environnement

Elles peuvent aussi être écrites dans un fichier `.env` à la racine du dépôt ; une variable déjà définie dans l'environnement l'emporte.

| Variable | Défaut | Rôle |
|---|---|---|
| `HOST`, `PORT` | `127.0.0.1`, `3300` | adresse d'écoute |
| `OLOGICDB_DATA_DIR` | `./data` | configuration, clé maître |
| `OLOGICDB_SECRET` | fichier `secret.key` | clé maître (32 octets en base64) |
| `OLOGICDB_SQLITE_DIRS` | `<data>/sqlite` | dossiers dont les fichiers SQLite peuvent être ouverts |
| `OLOGICDB_SECURE_COOKIE` | désactivé | `1` : cookie réservé à HTTPS |
| `OLOGICDB_TRUST_PROXY` | désactivé | nombre de proxys placés devant OlogicDB (`1` en général), pour lire l'adresse réelle dans leurs en-têtes |
| `OLOGICDB_MONGO_TOOLS` | PATH | dossier de `mongodump` et `mongorestore` |
| `OLOGICDB_SETUP_TOKEN` | aléatoire | jeton d'installation imposé |
| `OLOGICDB_LICENSING` | activé | `off` : aucun envoi au service de licences |

**Sauvegarde** : conservez le dossier de données. Sans la clé maître, les mots de passe des connexions sont perdus.

## Organisation

```
apps/server       API Fastify
apps/web          interface React
apps/desktop      application Electron
packages/shared   types et schémas communs
packages/drivers  un adaptateur par moteur
```
