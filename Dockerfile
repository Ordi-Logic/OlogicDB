FROM node:22-slim AS build
WORKDIR /app
COPY . .
# --ignore-scripts : argon2 et better-sqlite3 livrent des binaires précompilés.
RUN npm ci --ignore-scripts && npm run build && npm prune --omit=dev --ignore-scripts

# Outils officiels de sauvegarde et de restauration.
FROM mongo:7 AS mongo

FROM node:22-slim
# Clients PostgreSQL de chaque version majeure (OlogicDB prend celle du serveur), depuis le dépôt du
# projet PostgreSQL, et client MariaDB pour MariaDB et MySQL : ils servent aux sauvegardes.
RUN apt-get update && apt-get install -y --no-install-recommends libgssapi-krb5-2 ca-certificates curl \
 && curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc -o /usr/share/keyrings/pgdg.asc \
 && . /etc/os-release \
 && echo "deb [signed-by=/usr/share/keyrings/pgdg.asc] https://apt.postgresql.org/pub/repos/apt ${VERSION_CODENAME}-pgdg main" > /etc/apt/sources.list.d/pgdg.list \
 && apt-get update && apt-get install -y --no-install-recommends \
      postgresql-client-14 postgresql-client-15 postgresql-client-16 postgresql-client-17 postgresql-client-18 mariadb-client \
 && apt-get purge -y --auto-remove curl && rm -rf /var/lib/apt/lists/*
COPY --from=mongo /usr/bin/mongodump /usr/bin/mongorestore /usr/local/bin/
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3300 OLOGICDB_DATA_DIR=/data OLOGICDB_INSTALL_TYPE=docker
COPY --from=build /app/package.json /app/LICENSE ./
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/apps/server/package.json apps/server/
COPY --from=build /app/apps/server/dist apps/server/dist
COPY --from=build /app/apps/web/dist apps/web/dist
RUN mkdir -p /data/sqlite && chown -R node:node /data
USER node
VOLUME /data
EXPOSE 3300
CMD ["node", "apps/server/dist/index.js"]
