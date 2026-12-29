FROM node:24-bookworm-slim

WORKDIR /app

COPY agents/ ./agents


COPY observability_tool/ ./observability_tool/

# Dependencies first, so code changes don't reinstall them
COPY otto-backend/package.json otto-backend/package-lock.json* ./
RUN npm install --omit=dev && npm cache clean --force

COPY otto-backend ./otto-backend


USER node
EXPOSE 4000
CMD ["npx","tsx","./otto-backend/src/index.ts"]
