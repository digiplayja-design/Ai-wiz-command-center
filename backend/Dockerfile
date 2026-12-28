FROM node:24.14.0-trixie-slim@sha256:8c8f12cedb96c3b59642cf30d713943c2b223990c9919b96a141681f62e6e292 AS base
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates ffmpeg fonts-dejavu-core postgresql-client-17 \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app

FROM base AS dependencies
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --install-strategy=nested --no-audit --no-fund

# Isolate SDK dependencies from the web process. No server starts at app boot.
FROM base AS temporal-build
WORKDIR /opt/temporal_pilot
COPY temporal_pilot/package.json temporal_pilot/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
    && find node_modules/@temporalio/core-bridge/releases -mindepth 1 -maxdepth 1 -type d ! -name x86_64-unknown-linux-gnu -exec rm -rf -- {} +
COPY temporal_pilot/install-cli.mjs temporal_pilot/service.mjs ./
RUN node install-cli.mjs
COPY temporal_pilot/ ./
RUN node compile.mjs && node --check pilot.mjs && bin/temporal --version

# Isolated dependencies for manual, owner-bound browser checks only.
FROM base AS browser-build
WORKDIR /app/owner_browser
COPY owner_browser/package.json owner_browser/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY owner_browser/ ./
RUN node --test bridge.test.mjs

# Install the scoped agent SDK independently from the shared server.
FROM base AS work-deps
WORKDIR /app/owner_work
COPY owner_work/package.json owner_work/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund

FROM base AS runtime
ENV NODE_ENV=production
COPY --from=dependencies --chown=node:node /app/node_modules ./node_modules
COPY --from=temporal-build /opt/temporal_pilot /opt/temporal_pilot
COPY --chown=node:node . .
COPY --from=browser-build /app/owner_browser/node_modules ./owner_browser/node_modules
COPY --from=work-deps /app/owner_work/node_modules ./owner_work/node_modules
RUN for file in owner_work/private/*.mjs; do node --check "$file" || exit 1; done \
    && node --test owner_work/test/coordinator.test.mjs
RUN mkdir -p /app/logs && chown node:node /app /app/logs
USER node
RUN npm run k135z:verify-sdk && node --check server.js \
    && node --test test/logo_studio.test.cjs test/logo_jobs.test.mjs test/social_reactions.test.mjs test/social_online_push.test.mjs test/pod_small_talk.test.mjs test/pod_routes.test.mjs test/pod_providers.test.mjs test/pod_runtime.test.mjs \
    && ffmpeg -hide_banner -loglevel error -nostdin -y -f lavfi \
       -i anullsrc=r=16000:cl=mono -t 0.1 -c:a libmp3lame -b:a 64k -f mp3 /dev/null
CMD ["sh", "-c", "npm run k135z:verify-sdk && exec node --import ./owner_work/private/watch.mjs server.js"]
