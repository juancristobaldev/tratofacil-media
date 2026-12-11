# =========================
# BUILD STAGE
# =========================
FROM node:20-alpine AS builder

WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY tsconfig.json nest-cli.json ./
COPY src ./src

RUN npm run build

#
# =========================
# PRODUCTION STAGE
# =========================
FROM node:20-alpine

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

ENV NODE_ENV=production

COPY --from=builder /app/dist ./dist
RUN node -e "const fs = require('node:fs'); require('@nestjs/core'); if (!fs.existsSync('dist/main.js')) process.exit(1); if (fs.existsSync('node_modules/typescript') || fs.existsSync('node_modules/jest')) process.exit(1)"

EXPOSE 3002

CMD ["node", "dist/main"]
