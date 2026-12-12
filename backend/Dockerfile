FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

FROM build AS migrate
COPY --chown=node:node drizzle.config.ts ./
COPY --chown=node:node drizzle ./drizzle
USER node
CMD ["npm", "run", "db:migrate"]

FROM node:24-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build --chown=node:node /app/dist ./dist
USER node
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 8000) + '/api/db-health', {signal: AbortSignal.timeout(4000)}).then(r => {if (!r.ok) process.exitCode = 1;}).catch(() => {process.exitCode = 1;});"]
CMD ["node", "dist/server.js"]
