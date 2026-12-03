# DashNZB

**DashNZB** is a clean-room, self-contained Rust NZB downloader licensed under the MIT License.

## Key Properties

- **Single self-contained binary**: Zero external runtime binaries required (`par2`, `unrar`, `7z`, `tar`, `unzip`, OpenSSL, SQLite, and libbz2 are all built statically into the Rust binary).
- **Pure-Rust PAR2 Engine**: Spec-compliant PAR 2.0 packet parser, streaming MD5/CRC32 download verification (0-byte disk re-read when metadata arrives first), multi-set on-demand recovery volume fetch, and $GF(2^{16})$ Reed-Solomon in-place repair.
- **Pure-Rust Archive & Direct Unpack**: Self-contained ZIP, TAR/TAR.GZ/TAR.BZ2, 7z, and clean-room RAR4 multi-volume extraction, Direct Unpack streaming during download with automatic fallback on PAR2 repair/encryption, recursive nested extraction, and path-traversal boundary protection.
- **Async NNTP Pipeline & Multi-Provider Pool**: Chunk-resilient RFC 3977 multiline & dot-unstuffing reader, configurable per-connection pipelining (`articles_per_request`), priority groups (`0..99`), retention optimization, `Required`/`Optional` failover, TLS with configurable certificate verification levels, SOCKS5 (anonymous/auth + remote DNS), and HTTP CONNECT proxy support with strict no-direct-fallback.
- **HTTP API, Web UI & Automation**: JSON/XML API, `apikey`/`nzbkey`/`config_lock`/`inet_exposure`, non-root `url_base` & `xff_trusted_hosts`, `scriptlog` API, `DASHNZB_*` script environment variables, watch folder, multi-feed RSS with ordered rules, built-in Newznab indexer search, multi-channel SMTP/Webhook/Script notifications, schedules, and legacy INI migration.
- **MIT Licensed**: Clean-room implementation with permissive MIT/Apache-2.0/BSD/ISC/Zlib dependencies.

## Workspace Layout

| Crate | Purpose |
| --- | --- |
| `crates/dashnzb-core` | Config, NZB strict/tolerant parser, yEnc codec, Direct Write storage & article cache, SQLite WAL state/backup/repair, pure-Rust PAR2, pure-Rust archives & Direct Unpack, categories, sorting/cleanup, dedup, schedules, legacy INI migration |
| `crates/dashnzb-nntp` | Async NNTP RFC 3977 protocol parser, SOCKS5 & HTTP CONNECT proxies, TLS client, pipelining, provider priority pool, bandwidth throttle |
| `crates/dashnzb-engine` | Download & post-processing orchestrator, fault injection, `DASHNZB_*` script runner, watch scanner, RSS engine, Newznab indexer search, SMTP/Webhook/Script notifier |
| `crates/dashnzb-api` | Axum HTTP API, auth & reverse-proxy trust checks, JSON/XML serializer, embedded Web UI |
| `crates/dashnzb-cli` | Self-contained `dashnzb` CLI binary (`serve`, `init`, `migrate`, `diagnose`, `version`) |
| `crates/dashnzb-testkit` | Offline deterministic fixtures, local NNTP/TLS, SOCKS5/HTTP proxy, HTTP, and SMTP simulators, black-box integration tests, and `proptest` fuzz suites |

## Build & Usage

```bash
# Build self-contained release binary
cargo build --release --bin dashnzb

# Run all unit, black-box integration, and property/fuzz tests
cargo test --workspace

# CLI usage
./target/release/dashnzb init --output ./dashnzb.toml
./target/release/dashnzb serve --config ./dashnzb.toml
./target/release/dashnzb migrate --ini /path/to/legacy.ini --output ./dashnzb.toml
./target/release/dashnzb diagnose --config ./dashnzb.toml
```

## Documentation

- [Specification & Test Coverage Matrix](docs/SPEC_COVERAGE.md)
- [Benchmarks & Resource Measurements](docs/BENCHMARKS.md)
- [Dependency & License Inventory](docs/DEPENDENCIES.md)
