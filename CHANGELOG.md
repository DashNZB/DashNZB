# Changelog

All notable changes to DashNZB are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/). Until 1.0, a minor version may
change configuration or API behaviour; such changes are listed under
**Changed**.

## [Unreleased]

### Added

- Search links: opening `/search?q=…` runs that search once, and the address
  follows each search so it can be reloaded, bookmarked or shared. Links take
  the Newznab parameters `t`, `cat`, `season`, `ep` and the ID fields.
- Browsers can add DashNZB as a search engine through `/opensearch.xml`.
- Config → App Connections, also in the setup wizard: enter the address and API
  key of a running Sonarr or Radarr, and DashNZB adds itself as a download
  client. It shows the changes first, checks that the program can read the
  finished downloads and adds a path mapping if needed.
- The same page adds the Usenet indexers of a running Prowlarr to DashNZB, so
  that its search covers them, and can make DashNZB a download client of
  Prowlarr.

### Changed

- The listen address is now a list of this computer's addresses. DashNZB
  refuses an address the computer does not have, and warns before a change that
  can lock you out because you opened the page from another device.
- Direct Unpack uses up to three CPU cores for RAR archives stored without
  compression and unpacks them up to 1.7 times as fast (measured on an Apple
  M5 Max).

### Fixed

- Listening on `::` accepts IPv4 connections on every system, and devices in the
  local network that connect this way no longer count as external.
- If DashNZB cannot listen on its address, the error now names that address.
- Indexers behind Prowlarr no longer wait for each other during a search, and one
  that has reached its request limit no longer stops the rest.
- Unpacking RAR5 archives that contain large program files (over 16 MiB) no
  longer fails with a checksum error.

## [0.1.0]

First public release.

### Added

- A single self-contained binary with built-in PAR2 repair and ZIP, TAR, 7z
  and RAR4/RAR5 extraction, including Direct Unpack during download.
- Async NNTP with pipelining, multiple providers with priority and failover,
  TLS, and SOCKS5 or HTTP CONNECT proxies.
- A Web UI in 13 languages and an HTTP API compatible with SABnzbd and NZBGet
  clients such as Sonarr, Radarr and Prowlarr.
- Watch folders, RSS with rules, Newznab search, schedules, notifications and
  NZBGet extension scripts.
- Built-in HTTPS with manual certificates or Let's Encrypt.
- A setup wizard that imports settings and history from a running SABnzbd or
  NZBGet, or settings from `sabnzbd.ini` or `nzbget.conf`. It shows the
  download folders and their free space, offers the release check and daily
  backups, and gives the address for Sonarr, Radarr or Prowlarr.
  `dashnzb migrate` moves a SABnzbd queue and history.
- Prometheus metrics at `/metrics`, including build version and commit and
  completed and failed job counts.
- Static Linux binaries for x86-64 and ARM64, and a multi-arch container image.

### Security

- Each new installation gets its own random Admin API key and NZB key, printed
  once at first start.
- A second DashNZB process cannot open a data directory that is already in use.

### Known limitations

- Release binaries are Linux only. Build from source for macOS or Windows.
- The setup wizard does not import queued jobs. A SABnzbd queue can be moved
  with `dashnzb migrate` and an API JSON export.
- SABnzbd does not share saved server passwords through its API. Enter them
  during the import, or import `sabnzbd.ini` instead.
- DashNZB has no built-in updater. The optional release check only notifies.

[Unreleased]: https://github.com/dashnzb/dashnzb/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/dashnzb/dashnzb/releases/tag/v0.1.0
