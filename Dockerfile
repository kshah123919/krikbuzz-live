FROM node:24-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json ./server/
COPY client/package.json ./client/
RUN npm ci --workspace server --omit=dev --no-audit --no-fund
COPY server/src ./server/src
ENV NODE_ENV=production
USER node
EXPOSE 3000
CMD ["node", "server/src/index.js"]
