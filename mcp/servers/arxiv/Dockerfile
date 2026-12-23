# arxiv-mcp-server (PyPI, same version as ~/code/arxiv-mcp-server) over HTTP, as a pod. Build: mcp/build-images.sh
FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 TRANSPORT=http HOST=0.0.0.0 PORT=8000
RUN pip install --no-cache-dir arxiv-mcp-server==0.7.2
EXPOSE 8000
# /papers is mounted from ~/.arxiv-mcp-server/papers, shared with Claude Code's arxiv server
CMD ["arxiv-mcp-server", "--storage-path", "/papers"]
