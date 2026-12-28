# Multi-stage slim Node 22 Dockerfile for gtasks-mcp (D27)
FROM oven/bun:1-slim AS builder
WORKDIR /app

COPY package.json bun.lock tsconfig.json ./
RUN bun install --frozen-lockfile

COPY src ./src
COPY scripts ./scripts
RUN bun run build && rm -rf node_modules && bun install --frozen-lockfile --production

FROM node:22-slim AS runtime
WORKDIR /app

ENV NODE_ENV=production

COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist

USER node

EXPOSE 3000
ENTRYPOINT ["node", "dist/index.js"]
