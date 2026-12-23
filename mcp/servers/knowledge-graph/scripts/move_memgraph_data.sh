#!/usr/bin/env bash
# Moves the graphs from the `docker compose` Memgraph (a Docker volume) to ~/.otto/memgraph, the folder
# the Memgraph pod mounts. Run once, with the knowledge graph turned off on the settings page.
# The Docker Memgraph stays stopped afterwards: two copies would drift apart.
set -euo pipefail
dest="$HOME/.otto/memgraph"
mkdir -p "$dest"
if [ -n "$(ls -A "$dest")" ]; then echo "$dest is not empty: nothing copied" >&2; exit 1; fi

docker stop kg-memgraph # writes a snapshot on exit, so the volume holds every graph
# Copied as root by the Memgraph image itself (the volume belongs to root), then given to its
# memgraph user (uid 101), which the pod runs as
docker run --rm --user root --entrypoint sh \
  -v knowledge-graph_kg_memgraph_data:/from:ro -v "$dest":/to \
  memgraph/memgraph:3.14.0 -c 'cp -a /from/. /to/ && chown -R 101:103 /to'
echo "Copied to $dest. Turn the knowledge graph on from the settings page."
