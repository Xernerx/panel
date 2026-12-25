FROM node:22-alpine AS builder
WORKDIR /app

RUN corepack enable && corepack prepare pnpm@12.30.1 --activate

COPY package.json pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/daemon/package.json apps/daemon/
COPY apps/web/package.json apps/web/

RUN pnpm install

COPY packages/shared packages/shared
COPY apps/daemon apps/daemon
COPY apps/web apps/web

RUN pnpm build

FROM node:22-alpine AS runner
WORKDIR /app

RUN apk add --no-cache git docker-cli docker-cli-compose openssh-client ca-certificates

ENV NODE_ENV=production
ENV PANEL_HOST=0.0.0.0
ENV PANEL_PORT=4060
ENV PANEL_DATA_DIR=/data
ENV PANEL_AUTO_PULSE_HEADLESS=false

COPY --from=builder /app/package.json /app/pnpm-workspace.yaml ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages/shared/package.json ./packages/shared/
COPY --from=builder /app/packages/shared/dist ./packages/shared/dist
COPY --from=builder /app/packages/shared/node_modules ./packages/shared/node_modules
COPY --from=builder /app/apps/daemon/package.json ./apps/daemon/
COPY --from=builder /app/apps/daemon/dist ./apps/daemon/dist
COPY --from=builder /app/apps/daemon/node_modules ./apps/daemon/node_modules
COPY --from=builder /app/apps/web/dist ./apps/web/dist

VOLUME ["/data"]
EXPOSE 4060

CMD ["node", "apps/daemon/dist/index.js"]
