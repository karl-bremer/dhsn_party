FROM node:26-slim

# git + ssh: Admin-Änderungen am allgemeinen Pool committen und pushen (CONTENT_GIT_COMMIT/CONTENT_GIT_PUSH)
RUN apt-get update && apt-get install -y --no-install-recommends git openssh-client ca-certificates && rm -rf /var/lib/apt/lists/*

WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY src ./src
COPY public ./public
# KI-Prompt und Beispielpaket für die Seite "Meine Inhalte"
COPY content/PROMPT.md content/beispiel/erp-beispiel.yaml ./templates/

# content/ und data/ kommen als Volumes von außen (siehe docker-compose.yml)
RUN mkdir -p /app/data /app/content && chown -R node:node /app
USER node

ENV PORT=3000 DATA_DIR=/app/data CONTENT_DIR=/app/content
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "src/server/main.ts"]
