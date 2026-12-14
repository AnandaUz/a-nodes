FROM node:20-slim AS builder

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/*

# root configs
COPY package*.json ./
COPY tsconfig*.json ./

# workspace configs
COPY client/package*.json ./client/
COPY server/package*.json ./server/
COPY server/tsconfig*.json ./server/

# install (npm увидит workspaces)
RUN npm ci

# sources
COPY server ./server
COPY shared ./shared

# build
RUN npm run build:server
RUN npm prune --omit=dev

# ---------- runtime ----------
FROM node:20-slim

WORKDIR /app
ENV NODE_ENV=production
ENV PORT=8080

COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/server/dist ./server/dist
COPY --from=builder /app/package*.json ./
COPY --from=builder /app/server/package*.json ./server/

USER node

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server/dist/server/src/index.js"]