#!/usr/bin/env bash
# Builds the MCP server images run as pods from the settings page and loads them into kind.
# Usage: mcp/build-images.sh [knowledge-graph|project-dashboard|openalex|arxiv|gmail ...]  (default: all)
# Base images: if the Docker daemon cannot pull (proxy), load them with
#   python3 -I mcp/servers/knowledge-graph/scripts/pull_image.py library/python 3.12-slim python.tar && docker load -i python.tar
#   (same for memgraph/memgraph 3.14.0)
set -euo pipefail
cd "$(dirname "$0")/servers"

declare -A DIRS=(
  [knowledge-graph]=knowledge-graph
  [project-dashboard]=project-dashboard
  [openalex]=semantic-scholar
  [arxiv]=arxiv
  [gmail]=gmail
)

for name in "${@:-${!DIRS[@]}}"; do
  dir=${DIRS[$name]:?unknown server $name}
  echo "── otto-mcp-$name"
  docker build -t "otto-mcp-$name:latest" "$dir"
  kind load docker-image "otto-mcp-$name:latest"
done

# Memgraph runs from its official image, also loaded into kind
kind load docker-image memgraph/memgraph:3.14.0
