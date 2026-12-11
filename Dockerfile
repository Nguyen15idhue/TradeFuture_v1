# syntax=docker/dockerfile:1

FROM node:22-alpine AS web-build
WORKDIR /app
COPY package.json package-lock.json ./
COPY web/package.json ./web/
RUN npm ci --no-audit --no-fund
COPY web ./web
RUN npm --workspace web run build

FROM node:22-alpine AS server-build
WORKDIR /app
COPY package.json package-lock.json tsconfig.json tsconfig.server.json ./
COPY web/package.json ./web/
RUN npm ci --no-audit --no-fund
COPY src ./src
COPY shared ./shared
COPY scripts ./scripts
RUN npm run build:server

FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
COPY web/package.json ./web/
RUN npm ci --omit=dev --no-audit --no-fund
COPY --from=server-build /app/dist ./dist
COPY --from=web-build /app/public ./public
COPY db ./db
# knowledge_search reads docs + rule source at runtime; without these the
# container answers "không có trong hệ thống" for every question.
COPY docs ./docs
COPY src/rules ./src/rules
USER node
EXPOSE 8787
CMD ["node", "dist/src/server.js"]
