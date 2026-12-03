# syntax=docker/dockerfile:1
# vscout-web: the PWA on nginx, with /api and /mqtt proxied to the API and broker containers.
# Built for linux/amd64 (see DOCKER.md at the repo root). Build from app/:
#   docker buildx build --platform linux/amd64 -t vscout-web .
FROM --platform=$BUILDPLATFORM node:24-bookworm-slim AS build
WORKDIR /app
ENV CI=true
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
# An optional extra CA for builds behind a TLS-inspecting proxy: --secret id=ca,src=<bundle.crt>.
# A build secret is never stored in the image.
RUN --mount=type=secret,id=ca,required=false \
    if [ -f /run/secrets/ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/ca; fi; \
    pnpm install --frozen-lockfile
COPY . .
# the commit shown in Settings → About (scripts/build-defines.ts); no .git in the build context
ARG GIT_SHA=dev
ENV GITHUB_SHA=${GIT_SHA}
RUN pnpm build

FROM nginx:1.27-alpine
ENV API_UPSTREAM=api:8080 \
    MQTT_UPSTREAM=emqx:8083 \
    NGINX_RESOLVER=127.0.0.11 \
    NGINX_ENVSUBST_OUTPUT_DIR=/etc/nginx/vscout/conf.d
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf
COPY deploy/security-headers.conf /etc/nginx/vscout/security-headers.conf
COPY deploy/docker/proto.conf /etc/nginx/conf.d/00-proto.conf
COPY deploy/docker/proxy.conf.template /etc/nginx/templates/proxy.conf.template
COPY --from=build /app/dist/client /srv/vscout
RUN mkdir -p /etc/nginx/vscout/conf.d
EXPOSE 80
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1/version.json || exit 1
