FROM node:22-alpine AS build
WORKDIR /app
COPY package*.json tsconfig.json ./
RUN npm config set registry=https://registry.aws.platform.vpbank.dev/repository/npm-proxy/
RUN npm ci
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8000 DATA_FILE=/app/data/state.json
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY public ./public
COPY contract ./contract
COPY registry_docs ./registry_docs
COPY package.json ./
# The server runs as "node" (uid 1000) and writes only here. A mounted volume must be writable by that uid.
RUN mkdir -p data && chown node:node data
USER node
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + process.env.PORT + '/health', { signal: AbortSignal.timeout(4000), redirect: 'error' }).then(response => process.exit(response.status === 200 ? 0 : 1)).catch(() => process.exit(1))"]
CMD ["node", "dist/http.js"]
