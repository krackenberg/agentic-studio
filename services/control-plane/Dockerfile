# Build from the repository root so the shared core is in the build context:
#   docker build -f services/control-plane/Dockerfile .
FROM node:22.21.1-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/package.json
COPY packages/core/src packages/core/src
COPY services/control-plane/package.json services/control-plane/tsconfig.json services/control-plane/
COPY services/control-plane/config services/control-plane/config
COPY services/control-plane/policies services/control-plane/policies
COPY services/control-plane/src services/control-plane/src
RUN npm ci --omit=dev --workspace services/control-plane --include-workspace-root=false \
  && mkdir -p /app/services/control-plane/data && chown -R node:node /app
USER node
WORKDIR /app/services/control-plane
ENV PORT=8787 DATABASE_PATH=/app/services/control-plane/data/pr-3po.db
EXPOSE 8787
CMD ["node", "--experimental-strip-types", "src/server.ts"]
