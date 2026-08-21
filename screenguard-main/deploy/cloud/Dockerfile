FROM node:20-bookworm-slim

WORKDIR /app/packages/server-app
COPY packages/server-app/package.json ./package.json
RUN npm install --omit=dev --no-audit --no-fund \
    && npm install --omit=dev --no-audit --no-fund sqlite3@5.1.7

COPY packages/server-app/src ./src
COPY packages/server-app/admin-web ./admin-web

ENV NODE_ENV=production
CMD ["node", "src/index.js"]
