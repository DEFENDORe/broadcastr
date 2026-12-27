# broadcastr server (no desktop app): docker build -t broadcastr .
#   docker run -d -p 7700:7700 -v broadcastr:/data -v /path/to/media:/media:ro -v /path/to/recordings:/recordings broadcastr
FROM node:22-slim AS build
WORKDIR /src
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY packages/server/package.json packages/server/
COPY packages/web/package.json packages/web/
COPY packages/desktop/package.json packages/desktop/
RUN ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm ci --ignore-scripts
COPY . .
RUN npm run build
# The ffmpeg broadcastr ships (Jellyfin's build, checked against its known SHA-256)
RUN node scripts/ffmpeg.mjs --out /src/vendor/ffmpeg

FROM node:22-slim
# ca-certificates: ffmpeg checks the providers' https certificates against them
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /src/packages/server/dist ./
# Beside the server, where it looks for it first
COPY --from=build /src/vendor/ffmpeg ./ffmpeg
ENV BROADCASTR_DATA=/data BROADCASTR_RECORDINGS=/recordings
# Ready for whoever runs it as somebody else than root (--user 1000:1000, docs/install.md): a new volume takes over
# whose these are. Not the default, as the volumes of those who have it already belong to root
RUN mkdir -p /data /recordings && chown node:node /data /recordings
VOLUME ["/data", "/recordings"]
# 7701 and 7702 are for remote access (https, and the certificate's proof): docs/remote-access.md
EXPOSE 7700 7701 7702
HEALTHCHECK --interval=1m --timeout=10s --start-period=1m CMD ["node", "-e", \
  "fetch('http://127.0.0.1:7700/api/status').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "server.mjs", "--host", "0.0.0.0", "--port", "7700"]
