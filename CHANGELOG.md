# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.0] - unreleased

### Added
- First version.
- Connections to Meilisearch (HTTP or HTTPS, optional API key), directly or through an
  SSH jump host (SSH agent, key file or password; host key fingerprint confirmation;
  reconnects), stored in a local YAML file that can be edited in the app (add, edit,
  test, duplicate, delete) or by hand. Read-only connections.
- Overview with version, sizes, indexes and tasks; automatic refresh.
- Indexes: create, rename, primary key, swap, compact, delete.
- Documents: browse with filter, sort and fields; edit, duplicate, delete (one, many, by
  filter, all); add JSON; import JSON, NDJSON and CSV files in batches; export to JSON
  or NDJSON; edit by function. Large numeric IDs and field order are kept.
- Search: filters, sort, facets and facet search, hybrid search, ranking scores,
  highlights, similar documents, extra parameters as JSON, copy as curl.
- Settings: every setting, per setting or as one JSON, with a diff before saving and
  resets; embedder API keys are not sent back.
- Index statistics with the field distribution.
- Tasks and batches: filters, details, cancel and delete; changes made in the app are
  followed until they finish.
- API keys: create, rename, delete; tenant tokens.
- Operations: dumps, snapshots, export to another instance, experimental features,
  webhooks, network, log level, metrics, task queue compaction.
- A request console for every route, with history and copy as curl.
- Resizable panes; the connection list can be hidden.
- Light, dark and system themes; English, Simplified Chinese and Traditional Chinese.
- Packages for macOS (amd64, arm64), Windows (amd64, arm64) and Linux (amd64, arm64;
  plain binary and .deb).
