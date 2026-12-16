ARG RUST_IMAGE=rust:1-bookworm

FROM ${RUST_IMAGE} AS builder
WORKDIR /src

COPY Cargo.toml Cargo.lock ./
COPY .cargo ./.cargo
COPY crates ./crates

ARG DASHNZB_BUILD_COMMIT
RUN cargo build --release --locked -p dashnzb-cli --bin dashnzb \
    && strip /src/target/release/dashnzb

FROM debian:bookworm-slim AS runtime

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates tzdata \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /data

COPY --from=builder /src/target/release/dashnzb /usr/local/bin/dashnzb
COPY docker/entrypoint.sh /usr/local/bin/dashnzb-entrypoint
RUN chmod 0755 /usr/local/bin/dashnzb-entrypoint

LABEL org.opencontainers.image.title="DashNZB" \
      org.opencontainers.image.description="Self-contained Rust NZB downloader" \
      org.opencontainers.image.source="https://github.com/dashnzb/dashnzb" \
      org.opencontainers.image.licenses="MIT"

ENV RUST_LOG=info
EXPOSE 8080
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD ["/usr/local/bin/dashnzb", "healthcheck", "--url", "http://127.0.0.1:8080/healthz"]

ENTRYPOINT ["/usr/local/bin/dashnzb-entrypoint"]
CMD ["--data-dir", "/data", "serve", "--host", "0.0.0.0", "--port", "8080"]
