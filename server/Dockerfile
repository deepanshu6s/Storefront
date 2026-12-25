# syntax=docker/dockerfile:1

# Stage 1: Build TypeScript server (dist/server.js + dist/worker.js)
FROM node:24-slim AS builder
WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY server/package.json ./server/
COPY client/package.json ./client/

# Include root workspace devDependencies (typescript) required by `tsc -p tsconfig.build.json`.
RUN npm ci --workspace=server --include-workspace-root

COPY server ./server
RUN npm run build --workspace=server

# Stage 2: Production runtime dependencies only
FROM node:24-slim AS deps
WORKDIR /app

COPY package.json package-lock.json ./
COPY server/package.json ./server/
COPY client/package.json ./client/

RUN npm ci --omit=dev --workspace=server

# Stage 3: Minimal non-root production image
FROM node:24-slim AS production
WORKDIR /app
ENV NODE_ENV=production

COPY --from=deps --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/server/package.json ./package.json
COPY --from=builder --chown=node:node /app/server/dist ./dist
COPY --from=builder --chown=node:node /app/server/migrations ./migrations
COPY --from=builder --chown=node:node /app/server/scripts ./scripts

USER node
EXPOSE 3000

HEALTHCHECK --interval=15s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/health/live').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

# Override command with ["node", "dist/worker.js"] for the dedicated worker container.
CMD ["node", "dist/server.js"]
