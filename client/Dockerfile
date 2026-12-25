# syntax=docker/dockerfile:1

FROM node:24-slim AS builder
WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY client/package.json ./client/
COPY server/package.json ./server/

# Include root workspace devDependencies (typescript) required by `tsc --noEmit -p tsconfig.json`.
RUN npm ci --workspace=client --include-workspace-root

COPY client ./client
RUN npm run build --workspace=client

FROM nginxinc/nginx-unprivileged:1.28-alpine AS production
COPY client/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/client/dist /usr/share/nginx/html

USER nginx
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=5s --start-period=5s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:8080/healthz || exit 1
