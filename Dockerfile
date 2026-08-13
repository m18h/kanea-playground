FROM node:22-alpine AS wasm
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm install --no-audit --no-fund --no-save --fetch-retries=5 --fetch-timeout=120000 \
      "wabt@$(node -p 'require("/app/package.json").devDependencies.wabt')"
COPY wasm/fn.wat wasm/build-fn.mjs ./wasm/
RUN node wasm/build-fn.mjs

FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY package.json server.js ./
COPY lib ./lib
COPY public ./public
COPY --from=wasm /app/pkg/fn.wasm ./pkg/fn.wasm
EXPOSE 8080
USER node
HEALTHCHECK --interval=15s --timeout=3s --retries=3 CMD wget -qO- http://127.0.0.1:8080/healthz || exit 1
CMD ["node", "server.js"]
