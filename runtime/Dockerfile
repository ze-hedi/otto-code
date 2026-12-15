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
COPY runtime/src/ ./runtime/src/

# The project's playground is mounted here
ENV WORKSPACE=/workspace PORT=8080 NODE_ENV=production HOME=/tmp
RUN mkdir /workspace && chown node:node /workspace
USER node

EXPOSE 8080
CMD ["npx", "tsx", "runtime/src/server.ts"]
