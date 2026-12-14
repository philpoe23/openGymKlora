# Klora's database: a stock PocketBase binary, nothing added.
#
# The API (STORAGE=pocketbase) signs in as the superuser named by PB_ADMIN_EMAIL /
# PB_ADMIN_PASSWORD, creates the collections it needs and keeps every record here. The same
# account opens the dashboard at /_/ (docs/KLORA_COOLIFY.md, "Viewing the database").
#
# The version is pinned and the download checked against the release's checksums, so a build
# never picks up a binary nobody looked at. To upgrade: change PB_VERSION and both sums (from
# checksums.txt on the release page), and read the release notes first — PocketBase is pre-1.0
# and a minor version can change the API the app relies on.

FROM alpine:3.22

ARG PB_VERSION=0.40.6
ARG PB_SHA256_AMD64=0e1f609158ed945f809f8a02ae012aa0427129c66ebb63c1aee76f2c0309373f
ARG PB_SHA256_ARM64=d22c66ceb67ca92b7d767f36d826e848a276bcfa3c197ead20bf87c42208984f
# Filled in by BuildKit (docker compose, docker buildx) for the platform being built.
ARG TARGETARCH

LABEL org.opencontainers.image.title="klora-pocketbase" \
      org.opencontainers.image.description="PocketBase for Klora Fitness" \
      org.opencontainers.image.licenses="MIT"

# ca-certificates: PocketBase sends mail and fetches OAuth/S3 over HTTPS when told to.
# The rest of the image is busybox, which also gives the healthcheck its wget.
RUN apk upgrade --no-cache && apk add --no-cache ca-certificates

RUN set -eu; \
    arch="${TARGETARCH:-amd64}"; \
    case "$arch" in \
      amd64) sum="$PB_SHA256_AMD64" ;; \
      arm64) sum="$PB_SHA256_ARM64" ;; \
      *) echo "no PocketBase build pinned for architecture '$arch' (amd64 and arm64 only)" >&2; exit 1 ;; \
    esac; \
    zip="pocketbase_${PB_VERSION}_linux_${arch}.zip"; \
    wget -q -O "/tmp/$zip" "https://github.com/pocketbase/pocketbase/releases/download/v${PB_VERSION}/$zip"; \
    echo "$sum  /tmp/$zip" | sha256sum -c -; \
    unzip -q "/tmp/$zip" pocketbase -d /usr/local/bin; \
    rm "/tmp/$zip"; \
    chmod 755 /usr/local/bin/pocketbase; \
    /usr/local/bin/pocketbase --version

COPY entrypoint.sh /usr/local/bin/entrypoint.sh
# The repo keeps *.sh in LF (.gitattributes), but a checkout made before that rule, or an editor
# that ignores it, leaves CRLF behind — and "/bin/sh^M: not found" is a miserable way to find out.
RUN sed -i 's/\r$//' /usr/local/bin/entrypoint.sh && chmod 755 /usr/local/bin/entrypoint.sh

# Everything PocketBase keeps: data.db, auxiliary.db, storage/ and backups/. Mount it.
VOLUME ["/pb_data"]
EXPOSE 8090

# Short interval on purpose: the api service waits for "healthy" before it starts.
HEALTHCHECK --interval=10s \
            --timeout=5s \
            --start-period=10s \
            --retries=6 \
            CMD wget -q --spider http://127.0.0.1:8090/api/health || exit 1

ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
