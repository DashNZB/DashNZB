# syntax=docker/dockerfile:1
ARG RUST_IMAGE=rust:1.101.0-bookworm

FROM ${RUST_IMAGE} AS builder
WORKDIR /src

COPY Cargo.toml Cargo.lock ./
COPY .cargo ./.cargo
COPY crates ./crates

ARG DASHNZB_BUILD_COMMIT
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/usr/local/cargo/git \
    --mount=type=cache,target=/src/target \
    cargo build --release --locked -p dashnzb-cli --bin dashnzb \
    && mkdir -p /out \
    && cp /src/target/release/dashnzb /out/dashnzb \
    && strip /out/dashnzb

FROM debian:bookworm-slim AS runtime-base

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates tzdata \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /data

COPY --chmod=0755 docker/entrypoint.sh /usr/local/bin/dashnzb-entrypoint

LABEL org.opencontainers.image.title="DashNZB" \
      org.opencontainers.image.description="Self-contained Rust NZB downloader" \
      org.opencontainers.image.source="https://github.com/dashnzb/dashnzb" \
      org.opencontainers.image.licenses="MIT"

ENV RUST_LOG=info
ENV DASHNZB_DATA_DIR=/data
EXPOSE 8080
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD ["/usr/local/bin/dashnzb", "healthcheck"]

ENTRYPOINT ["/usr/local/bin/dashnzb-entrypoint"]
CMD ["--data-dir", "/data", "serve", "--host", "0.0.0.0"]

FROM runtime-base AS runtime-prebuilt
ARG PREBUILT_BIN=dist/dashnzb
COPY --chmod=0755 ${PREBUILT_BIN} /usr/local/bin/dashnzb

FROM runtime-base AS runtime
COPY --from=builder /out/dashnzb /usr/local/bin/dashnzb
