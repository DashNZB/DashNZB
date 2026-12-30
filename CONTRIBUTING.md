# Contributing to DashNZB

Start with the [local build](README.md#run-from-source). Use a disposable data
directory for development. The integration tests start local servers, so the
test environment needs permission to bind loopback ports.

## Checks

Run these commands from the repository root with rustup and Node.js installed.
rustup downloads the Rust version pinned in `rust-toolchain.toml`. When you raise
it, change `RUST_IMAGE` in the `Dockerfile` too.

```sh
cargo fmt --all -- --check
cargo clippy --locked --workspace --all-targets -- -D warnings
cargo test --locked --workspace --tests
node --test tools/webui/test_webui_i18n.cjs tools/webui/test_webui_responsive.cjs
```

For UI changes, check Dash, Phosphor, Brutal, Aurora and Tonal at desktop
and mobile widths. Include the steps to reproduce the issue and how you
verified the fix. Report vulnerabilities [privately](SECURITY.md).

## Workspace layout

| Crate | Purpose |
| --- | --- |
| `crates/dashnzb-core` | Config, NZB strict/tolerant parser, yEnc codec, Direct Write storage & article cache, SQLite WAL state/backup/repair, pure-Rust PAR2, pure-Rust archives & Direct Unpack, categories, sorting/cleanup, dedup, schedules, legacy INI migration |
| `crates/dashnzb-nntp` | Async NNTP RFC 3977 protocol parser, SOCKS5 & HTTP CONNECT proxies, TLS client, pipelining, provider priority pool, bandwidth throttle |
| `crates/dashnzb-engine` | Download & post-processing orchestrator, fault injection, `DASHNZB_*` script runner, watch scanner, RSS engine, Newznab indexer search, SMTP/Webhook/Script notifier |
| `crates/dashnzb-api` | Axum HTTP API, auth & reverse-proxy trust checks, JSON/XML serializer, embedded Web UI |
| `crates/dashnzb-host` | Shared serve lifecycle (config load, engine, optional HTTP server, restart/stop) used by the CLI and embedding hosts |
| `crates/dashnzb-ffi` | C ABI and safe Rust API that run the engine inside native macOS/Windows clients |
| `crates/dashnzb-cli` | CLI entry point, configuration migration, diagnostics and health checks |
| `crates/dashnzb-testkit` | Offline deterministic fixtures, local NNTP/TLS, SOCKS5/HTTP proxy, HTTP, and SMTP simulators, black-box integration tests, and `proptest` fuzz suites |
| `crates/dashnzb-test-support` | Shared helpers for tests across the workspace |

## Local compatibility checks

Use Python 3.14+, a local Docker runtime and cached test images. The checks
use disposable data and run outside CI. Pass `--filters FILE` to the
differential tool to include your own NZBGet rules, one per line. The media
matrix checks type, title, year/date, season and episode numbers across
synthetic releases. It reports bilingual title and year-policy differences
separately. Use `--strict` to print and fail on every difference.

```sh
cargo build --locked -p dashnzb-testkit --examples
python3 tools/compatibility/differential.py --archives --seven /path/to/7zz
cargo build --locked -p dashnzb-cli
python3 tools/compatibility/arr_e2e.py --dashnzb target/debug/dashnzb
```
