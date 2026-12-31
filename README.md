# DashNZB

DashNZB is a self-hosted Usenet downloader written in Rust. Give it an NZB
file and it downloads the parts, repairs missing data with PAR2 when possible,
and unpacks the result. The web UI, repair engine and archive tools run in
one executable. You can download, repair and unpack without installing
separate `par2`, `unrar` or `7z` commands.

You need a **Usenet provider** to download files. An **indexer** is optional.
Add one to search from the web UI, or bring your own NZB files from a browser,
an RSS feed, Sonarr or Radarr.

[Quick start](#quick-start) · [Docker](#run-with-docker) · [Migration](REFERENCE.md#migration) · [Client APIs](REFERENCE.md#client-apis) · [Changelog](CHANGELOG.md)

## Quick start

Choose one way to start DashNZB. If you already have an extracted Linux
release, run `./dashnzb --data-dir "$HOME/dashnzb" serve`. Otherwise,
[build from source](#run-from-source) or [use Docker](#run-with-docker).

### Run from source

From the repository root, use stable Rust and a native build toolchain.
With rustup, the first build downloads the Rust version pinned for this project.
On Linux, install a C/C++ compiler, Make and CMake. On macOS, install the
Xcode Command Line Tools and CMake.

```sh
cargo build --locked --release --bin dashnzb
./target/release/dashnzb --data-dir "$HOME/dashnzb" serve
```

### Run with Docker

To build the image locally, run the following from the repository root as a
non-root user with Docker access. If port 8080 is busy, change the host port in
`-p 127.0.0.1:8080:8080` and use that port in your browser.

```sh
docker build -t dashnzb:local .
mkdir -p "$HOME/dashnzb-docker"
docker run -d --name dashnzb \
  -p 127.0.0.1:8080:8080 \
  -e PUID="$(id -u)" -e PGID="$(id -g)" \
  -v "$HOME/dashnzb-docker:/data" \
  --restart unless-stopped \
  dashnzb:local
docker logs dashnzb
```

Keep the `/data` mount when replacing the container. It holds the configuration,
database, credentials and downloads. Protect the directory and the first-run logs.

### First download

Open [127.0.0.1:8080](http://127.0.0.1:8080). On first start, DashNZB
prints the **Admin API key** in the terminal or container logs. Use it to
sign in. The key is also saved as `api_key` in the data directory's `dashnzb.toml`.

1. In the setup wizard, add your provider's NNTP hostname, port and
   credentials. Use the TLS settings your provider recommends and test the connection.
2. Drop an `.nzb` file onto the queue. To search instead, add a Newznab
   indexer under **Config → Indexers**, then open **Search**.
3. Open **History** when the job finishes. Expand the row to see where
   the files landed, how long each stage took and what happened if a stage failed.

By default, work in progress lives in `incomplete/` and finished files go
to `complete/` under the data directory. Allow space for both the downloaded
archives and their extracted contents during unpacking.

### Check the service

Run this on the same host in a second terminal.

```sh
curl -fsS http://127.0.0.1:8080/healthz
```

A healthy instance returns `{"status":"ok","service":"dashnzb"}`.

## Connect other apps

| Client | Connection | What to configure |
| --- | --- | --- |
| Sonarr or Radarr | [Config → Sonarr, Radarr and Prowlarr](REFERENCE.md#sonarr-radarr-and-prowlarr) | Enter its address and API key. DashNZB adds itself as a download client. |
| Prowlarr | [Config → Sonarr, Radarr and Prowlarr](REFERENCE.md#sonarr-radarr-and-prowlarr) | Enter its address and API key. DashNZB adds the Usenet indexers of Prowlarr to its own search. |
| NZBGet clients | [JSON-RPC](REFERENCE.md#nzbget-client-compatibility) | Use `/jsonrpc` and check the supported methods before switching. |
| SABconnect++ | [Browser extension](REFERENCE.md#sabconnect) | Append `/sabconnect` to the server URL. |
| Your own scripts | HTTP API | Send a [scoped key](REFERENCE.md#scoped-api-clients) in `X-Api-Key` to `/api?mode=queue&output=json`. |

In separate containers, use a shared Docker network and the server's container
name as the host. Mount the finished download directory at the same path in
each importer. For example, mount `$HOME/dashnzb-docker/complete` at
`/data/complete` in Sonarr. Leave the private `admin/` directory out of that mount.
If the paths differ, DashNZB can add the path mapping to Sonarr or Radarr.

The examples bind to localhost. For remote access, configure
[built-in HTTPS](REFERENCE.md#built-in-https) or a reverse proxy before
exposing the service. See the [security policy](SECURITY.md) for reporting issues.

## What you can control

| Goal | Where to start |
| --- | --- |
| Use a backup provider when articles are missing | Set your primary server to priority `0` and your backup to `1`. Each can use its own [proxy](REFERENCE.md#provider-proxy-selection). |
| Keep another release ready if the first fails | Group [alternative releases](REFERENCE.md#alternative-releases-and-queue-operations) and rank them by score. |
| Skip a file or retry just that file | Open [Queue → Files](REFERENCE.md#progress-and-file-controls). |
| Start watching a file before it finishes | Enable [hard-link previews](REFERENCE.md#preview-incomplete-files) on a shared filesystem. |
| Find out why a download was slow | Review the download timeline in History or run an [NNTP speed test](REFERENCE.md#measure-nntp-throughput). The test uses provider quota. |
| Automate incoming downloads | Configure [RSS filters, watch folders and scripts](REFERENCE.md#automation). |

DashNZB handles RAR, ZIP, 7z and TAR archives internally. Direct Unpack can
start extracting supported archives while parts are still arriving. Recovery
requires enough usable repair data. A second provider can help if it still
has articles missing from the first.

## Data and privacy

DashNZB stores queue state, history and performance data locally. Search
queries go to your enabled indexers. The optional daily update check contacts
GitHub and is off by default. Back up the configuration and `admin/` together
with the service stopped. A copy of the configuration alone can contain
references to credentials stored separately in `admin/secrets/`.

## Contributing

See [Contributing](CONTRIBUTING.md) for the workspace layout, test commands
and local compatibility checks.

## License

[MIT](LICENSE)
