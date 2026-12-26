# Build from the repo root: docker build -f observability/Dockerfile -t otto-observability .
FROM node:24-bookworm-slim

# DECISION: same toolchain as the runtime for now; the observability agents run on RawPiAgent,
# check whether they use the bash tool before dropping it.
RUN apt-get update && apt-get install -y --no-install-recommends \
      git curl ca-certificates ripgrep python3 python3-pip python3-venv \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Dependencies first, so code changes don't reinstall them
COPY observability/package.json observability/package-lock.json* ./
RUN npm install --omit=dev && npm cache clean --force

# RawPiAgent, used by the observability agents
COPY agents/ ./agents/
COPY common/ ./common/
# The observability agents (title, summarizer, taxonomy, judge)
COPY observability_tool/ ./observability_tool/
COPY observability/src/ ./observability/src/

# pi's custom models (same file as the runtime's); apiKey names an env var from the secret.
# The dir stays writable: the pod runs as the host user, not node.
COPY runtime/models.json ./pi-agent/models.json
RUN chmod 777 ./pi-agent

# The project's playground is mounted here
ENV WORKSPACE=/workspace PORT=8080 NODE_ENV=production HOME=/tmp PI_CODING_AGENT_DIR=/app/pi-agent
RUN mkdir /workspace && chown node:node /workspace
USER node

EXPOSE 8080
CMD ["npx", "tsx", "observability/src/server.ts"]
