FROM node:25-alpine AS build
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

FROM node:25-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=7010
COPY package.json package-lock.json* ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY assets ./assets
# yt-dlp resolves adult tube pages (PornHub, XVideos, …) into playable URLs at runtime.
# The musllinux build runs on Alpine without Python; TARGETARCH picks the right binary.
ARG YTDLP_VERSION=2026.12.12
ARG TARGETARCH
RUN set -eux; \
    case "${TARGETARCH:-amd64}" in \
      arm64|aarch64) asset="yt-dlp_musllinux_aarch64" ;; \
      *) asset="yt-dlp_musllinux" ;; \
    esac; \
    wget -qO /usr/local/bin/yt-dlp "https://github.com/yt-dlp/yt-dlp/releases/download/${YTDLP_VERSION}/${asset}" && \
    chmod 0755 /usr/local/bin/yt-dlp && \
    /usr/local/bin/yt-dlp --version
RUN mkdir -p /data && chown -R node:node /app /data
ENV SECRET_FILE=/data/quantum-secret
EXPOSE 7010
HEALTHCHECK --interval=5s --timeout=5s --start-period=5s --retries=6 \
  CMD wget -qO- "http://127.0.0.1:${PORT}/health" >/dev/null || exit 1
USER node
CMD ["node", "dist/index.js"]
