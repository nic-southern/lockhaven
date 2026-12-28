FROM golang:1.27-alpine AS agent
WORKDIR /src
COPY apps/lockhaven-agent ./
# With the agent_release_key build secret, agents embed the matching public key
# and later install only builds signed with it. Without it they are unsigned.
RUN --mount=type=secret,id=agent_release_key set -eu; \
  version="$(sed -n 's/^var Version = "\(.*\)"$/\1/p' internal/version/version.go)"; \
  test -n "$version"; \
  module=github.com/nic-southern/lockhaven/apps/lockhaven-agent/internal; \
  export CGO_ENABLED=0 RELEASE_KEY_FILE=/run/secrets/agent_release_key; \
  go build -o /usr/local/bin/sign-release ./cmd/sign-release; \
  public_key=""; \
  if [ -s "$RELEASE_KEY_FILE" ]; then public_key="$(sign-release public-key)"; fi; \
  for target in linux-amd64 linux-arm64 windows-amd64 windows-arm64; do \
    bin="/out/lockhaven-agent-$target"; \
    case "$target" in windows-*) bin="$bin.exe" ;; esac; \
    GOOS="${target%-*}" GOARCH="${target#*-}" go build -trimpath \
      -ldflags="-s -w -X $module/version.Version=$version -X $module/release.PublicKey=$public_key" \
      -o "$bin" ./cmd/lockhaven-agent; \
    sha256sum "$bin" | awk '{print $1}' > "$bin.sha256"; \
    if [ -n "$public_key" ]; then sign-release sign "$target" "$version" "$bin" > "$bin.sig"; fi; \
  done; \
  for arch in amd64 arm64; do \
    go run ./cmd/package-deb "$arch" "$version" "/out/lockhaven-agent-linux-$arch" "/out/lockhaven-agent-$arch.deb.in"; \
  done

FROM node:22-alpine AS base
WORKDIR /repo
RUN corepack enable

FROM base AS deps
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json tsconfig.package.json ./
COPY apps/web/package.json apps/web/package.json
COPY apps/lockhaven-agent/package.json apps/lockhaven-agent/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY packages/db/package.json packages/db/package.json
COPY packages/api-contract/package.json packages/api-contract/package.json
COPY packages/auth/package.json packages/auth/package.json
COPY packages/vpn/package.json packages/vpn/package.json
COPY packages/remote-access/package.json packages/remote-access/package.json
COPY packages/notifications/package.json packages/notifications/package.json
RUN pnpm install --frozen-lockfile

FROM deps AS build
COPY . .
RUN mkdir -p apps/web/public/install \
  && cp scripts/enroll-windows.ps1 apps/web/public/install/enroll-windows.ps1 \
  && cp scripts/enroll-linux.sh apps/web/public/install/enroll-linux.sh \
  && cp scripts/enroll-android.sh apps/web/public/install/enroll-android.sh \
  && cp scripts/uninstall-windows.ps1 apps/web/public/install/uninstall-windows.ps1 \
  && cp scripts/uninstall-linux.sh apps/web/public/install/uninstall-linux.sh \
  && cp scripts/install-lockhaven-agent.sh apps/web/public/install/install-lockhaven-agent.sh \
  && cp scripts/install-lockhaven-agent.ps1 apps/web/public/install/install-lockhaven-agent.ps1 \
  && cp scripts/print-asset-labels.sh apps/web/public/install/print-asset-labels.sh \
  && cp scripts/install-ptouch-print.sh apps/web/public/install/install-ptouch-print.sh
COPY --from=agent /out/ apps/web/public/install/
RUN pnpm --dir /repo build:packages && pnpm --filter @nms/web build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV HOSTNAME=0.0.0.0
RUN addgroup -g 1001 -S nodejs && adduser -S nextjs -u 1001
COPY --from=build /repo/apps/web/.next/standalone ./
COPY --from=build /repo/apps/web/.next/static ./apps/web/.next/static
COPY --from=build /repo/apps/web/public ./apps/web/public
USER nextjs
EXPOSE 3000
CMD ["node", "apps/web/server.js"]
