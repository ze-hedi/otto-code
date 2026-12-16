# Build from the repo root: docker build -f runtime/Dockerfile -t otto-runtime .
FROM node:24-bookworm-slim

# Toolchain for the agents' bash tool
RUN apt-get update && apt-get install -y --no-install-recommends \
      git curl ca-certificates ripgrep python3 python3-pip python3-venv \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Dependencies first, so code changes don't reinstall them
COPY runtime/package.json runtime/package-lock.json* ./
RUN npm install --omit=dev && npm cache clean --force

COPY agents/ ./agents/
# Observability agents (title, summarizer, taxonomy, judge), used by the eval pod
COPY observability_tool/ ./observability_tool/
COPY runtime/src/ ./runtime/src/

# pi's custom models (copy of ~/.pi/agent/models.json); apiKey names an env var from the secret.
# The dir stays writable: the pod runs as the host user, not node.
COPY runtime/models.json ./pi-agent/models.json
RUN chmod 777 ./pi-agent

# The project's playground is mounted here
ENV WORKSPACE=/workspace PORT=8080 NODE_ENV=production HOME=/tmp PI_CODING_AGENT_DIR=/app/pi-agent
RUN mkdir /workspace && chown node:node /workspace
USER node

EXPOSE 8080
CMD ["npx", "tsx", "runtime/src/server.ts"]
