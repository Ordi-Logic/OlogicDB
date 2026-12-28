FROM node:22-slim AS build
WORKDIR /app
COPY . .
# --ignore-scripts : argon2 et better-sqlite3 livrent des binaires précompilés.
RUN npm ci --ignore-scripts && npm run build && npm prune --omit=dev --ignore-scripts

# Outils officiels de sauvegarde et de restauration.
FROM mongo:7 AS mongo

FROM node:22-slim
RUN apt-get update && apt-get install -y --no-install-recommends libgssapi-krb5-2 ca-certificates && rm -rf /var/lib/apt/lists/*
COPY --from=mongo /usr/bin/mongodump /usr/bin/mongorestore /usr/local/bin/
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3300 OLOGICDB_DATA_DIR=/data
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/apps/server/package.json apps/server/
COPY --from=build /app/apps/server/dist apps/server/dist
COPY --from=build /app/apps/web/dist apps/web/dist
RUN mkdir -p /data/sqlite && chown -R node:node /data
USER node
VOLUME /data
EXPOSE 3300
CMD ["node", "apps/server/dist/index.js"]
