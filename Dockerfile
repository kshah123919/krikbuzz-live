FROM node:24-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json ./server/
COPY client/package.json ./client/
# Optional build-only trust bundle for managed networks. TLS checks stay enabled.
RUN --mount=type=secret,id=build_ca \
    if [ -f /run/secrets/build_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/build_ca; fi && \
    npm ci --workspace server --omit=dev --no-audit --no-fund
COPY server/src ./server/src
RUN chmod -R a+rX package.json server client/package.json
ENV NODE_ENV=production
USER node
EXPOSE 3000
CMD ["node", "server/src/index.js"]
