# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.1] - unreleased

### Added
- Disconnect button, next to the refresh button and on the connection in the list. It
  asks first when changed settings are not saved yet.
- Connections not used for 30 minutes are closed, SSH tunnel included; the next action
  connects again. A connection stays open while an import or export runs.

### Changed
- The app no longer opens the connection by itself when there is only one.
- Saving, adding or deleting a connection, or reloading the config, keeps the other
  connections open. Editing a connection that is not open no longer opens it. A
  connection cannot be changed or deleted while an operation runs on it.

### Fixed
- The icon of the open connection did not show whether it is connected (green) or failed (red).
- Windows: the text in the opened language and auto refresh lists touched the left border.
- Deleting the open connection left an empty page when others remained.
- Disconnecting, reloading the config and quitting no longer wait (up to a minute) for a
  jump host that does not answer.
- After the computer slept, an SSH tunnel that is dead is noticed within seconds instead
  of up to a minute.
- Changed settings were lost without asking when another index or connection was opened,
  and on refresh.
- A task enqueued just before switching to another connection was looked up on the wrong
  server.
- Comments were lost when a connection was added to a config file that held nothing else,
  or with a comment behind `connections:`.
- The "Format" button of the document editor did nothing.
- The dialogs to delete or empty an index said it has 0 documents while the index list was
  filtered.
- Saving or resetting one setting dropped the other changed settings, also those of an
  index opened meanwhile.
- Settings edited as one JSON were lost without asking on refresh, and when leaving the
  page; so were changed settings with the Reload button.
- The embedders were missing on the Search tab after switching to another index.
- Late answers of a connection or index that was left could show up on the new page.
- The progress dialog of an operation that ended at once could stay open forever.
- Linux: the text of the small drop-down lists (documents per page, content type) was cut
  off.

## [0.1.0] - 2026-12-15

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
