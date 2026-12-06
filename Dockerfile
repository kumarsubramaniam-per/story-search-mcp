# story-search-mcp: run with host networking so the story-search API's loopback-only host check passes.
#   docker build -t story-search-mcp .
#   docker run -d --name story-search-mcp --network host --env-file .env \
#     -v story-search-mcp-state:/app/state story-search-mcp
FROM node:24-slim

WORKDIR /app

# Full install: the server runs TypeScript directly with tsx, a dev dependency.
COPY package.json package-lock.json ./
RUN npm ci && npm cache clean --force

COPY tsconfig.json ./
COPY src ./src

RUN mkdir -p /app/state && chown node:node /app/state
USER node

ENV STATE_DIR=/app/state
EXPOSE 3100

HEALTHCHECK --interval=30s --timeout=3s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.MCP_PORT||3100)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

# node is pid 1 and receives SIGTERM from `docker stop` directly; src/main.ts handles it.
CMD ["node", "--import", "tsx", "src/main.ts"]
