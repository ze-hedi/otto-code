# The stdio Gmail server (github.com/jasonsum/gmail-mcp-server, the commit cloned in ~/mcp_server)
# served over Streamable HTTP at /mcp by mcp-proxy, as a pod. Build: mcp/build-images.sh
FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
RUN apt-get update && apt-get install -y --no-install-recommends git && rm -rf /var/lib/apt/lists/* \
 && pip install --no-cache-dir mcp-proxy==0.15.2 \
    "gmail @ git+https://github.com/jasonsum/gmail-mcp-server@da273b2e2e7324e9d875a312054fa440db29ddc9"
EXPOSE 8000
# /gmail is mounted from ~/.otto/gmail: credentials.json (OAuth client) and token.json (made by
# a first login on the host, since a pod cannot open a browser; refreshed here)
CMD ["mcp-proxy", "--host", "0.0.0.0", "--port", "8000", "--", \
     "gmail", "--creds-file-path", "/gmail/credentials.json", "--token-path", "/gmail/token.json"]
