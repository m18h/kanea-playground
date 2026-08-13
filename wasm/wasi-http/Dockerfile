FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund --fetch-retries=5 --fetch-timeout=120000
COPY wasm/wasi-http ./wasm/wasi-http
RUN node wasm/wasi-http/build.mjs

FROM scratch
COPY --from=build /app/pkg/http-fn.wasm /app.wasm
ENTRYPOINT ["/app.wasm"]
