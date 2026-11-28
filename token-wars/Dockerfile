# Token Wars — Production Docker Image
# node:22 ships node:sqlite unflagged (Node >= 22.13). On node:20 the same
# server falls back to the JSON store automatically, so either tag works.
FROM node:22-alpine

WORKDIR /app

# Install only production dependencies
COPY package*.json ./
RUN npm ci --omit=dev

# Copy source
COPY server/ ./server/
COPY shared/ ./shared/
COPY client/ ./client/

ENV NODE_ENV=production
ENV PORT=3000

EXPOSE 3000

CMD ["node", "server/index.js"]
