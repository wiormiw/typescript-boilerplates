# Built from the repository root: docker build -f apps/node/Dockerfile .
# Node strips the types itself, so there is no compile step and the image runs the sources.
FROM node:26-alpine AS install
RUN npm install --global pnpm@12.16.1
WORKDIR /app
# Only the lockfile: this layer, the slow one, is rebuilt when dependencies change, not when code does.
COPY pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm fetch --prod
COPY . .
RUN pnpm install --offline --frozen-lockfile --prod --filter . --filter '@starter/node...'

FROM node:26-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=install --chown=node:node /app /app
# Owned by node, so a volume mounted here starts writable.
RUN mkdir -p .data && chown node:node .data
USER node
EXPOSE 4700
CMD ["node", "apps/node/src/main.ts"]
