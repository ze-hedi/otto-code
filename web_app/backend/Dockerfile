FROM node:24-bookworm-slim

WORKDIR /app

COPY agents/ ./agents


COPY observability_tool/ ./observability_tool/

# Dependencies first, so code changes don't reinstall them
COPY web_app/backend/package.json web_app/backend/package-lock.json* ./
RUN npm install --omit=dev && npm cache clean --force

COPY web_app/backend ./web_app/backend


USER node 
EXPOSE 4000
CMD ["npx","tsx","./web_app/backend/src/index.ts"]