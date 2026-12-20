# docker build --target node -t starter:node .    |    docker build --target bun -t starter:bun .
FROM node:26-alpine AS deps
WORKDIR /app
RUN npm install -g pnpm@12
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps ./apps
COPY packages ./packages
COPY scripts ./scripts
COPY locales ./locales
RUN pnpm install --frozen-lockfile --prod

# <feature:node>
FROM node:26-alpine AS node
WORKDIR /app
ENV NODE_ENV=production
COPY --from=deps /app ./
RUN mkdir -p .data && chown node .data
USER node
CMD ["node", "apps/node/src/main.ts"]
# </feature>

# <feature:bun>
FROM oven/bun:1.5-alpine AS bun
WORKDIR /app
ENV NODE_ENV=production
COPY --from=deps /app ./
RUN mkdir -p .data && chown bun .data
USER bun
CMD ["bun", "apps/bun/src/main.ts"]
# </feature>
