# One image for every process. The command selects the role:
#   all      web server and background worker (default)
#   web      web server only (port 3000)
#   worker   background worker only
#   migrate  apply database migrations, then exit
#   cli …    the operator command, e.g. `cli settings list` (docs/deployment.md)

FROM node:26.15.0-bookworm-slim AS base
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/

FROM base AS deps
RUN npm ci --no-audit --no-fund

FROM deps AS build
COPY . .
RUN npm run build

FROM base AS prod-deps
# npm puts a dependency into apps/server/node_modules when node_modules holds
# another version of it (nodemailer, @better-auth/passkey); the image needs both.
RUN npm ci --omit=dev --workspace @crm/server --include-workspace-root=false --no-audit --no-fund \
    && mkdir -p apps/server/node_modules

FROM node:26.15.0-bookworm-slim AS runtime
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000
WORKDIR /app
COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=prod-deps --chown=node:node /app/apps/server/node_modules ./apps/server/node_modules
COPY --from=build --chown=node:node /app/package.json ./package.json
COPY --from=build --chown=node:node /app/apps/server/package.json ./apps/server/package.json
COPY --from=build --chown=node:node /app/apps/server/dist ./apps/server/dist
COPY --from=build --chown=node:node /app/apps/server/drizzle ./apps/server/drizzle
COPY --from=build --chown=node:node /app/apps/web/dist ./apps/web/dist
COPY --chown=node:node docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
# `cli …` in a terminal of a running container, e.g. on Coolify or with
# `docker compose exec app cli settings list`.
RUN printf '#!/bin/sh\nexec docker-entrypoint.sh cli "$@"\n' > /usr/local/bin/cli \
    && chmod 755 /usr/local/bin/cli
# The release workflow sets the version; images built from source have none.
ARG APP_VERSION=""
ENV APP_VERSION=${APP_VERSION}
USER node
EXPOSE 3000
ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["all"]
