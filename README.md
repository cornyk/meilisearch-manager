# Meilisearch Manager

[简体中文](README.zh-CN.md) · English

A desktop app for managing [Meilisearch](https://www.meilisearch.com/) servers:
browse and edit documents, try searches, change index settings, follow tasks and
manage API keys, directly or through an SSH jump host. Everything you would otherwise
do with `curl` against the Meilisearch API, plus a request console for the rest.

Connections live in a local config file, so there is no server, no account and no
login: start the app, pick a server, get to work.

![Documents of an index with one document opened](docs/screenshots/documents-light-en.png)

<p align="center">
  <img src="docs/screenshots/search-dark-zh-CN.png" width="49%" alt="Search, dark theme, Simplified Chinese">
  <img src="docs/screenshots/settings-light-en.png" width="49%" alt="Index settings">
</p>

## Features

- **Overview**: version, database size, indexes with their document counts,
  running and recent tasks, refreshed automatically.
- **Indexes**: create, rename, change the primary key, swap,
  compact, delete.
- **Documents**: page through them with a filter, sort and field list; open, edit,
  duplicate and delete them (one, a selection, by filter, or all); add JSON by hand;
  import JSON, NDJSON and CSV files of any size (sent in batches); export to JSON or
  NDJSON. Numeric IDs above 2^53 and the field order are kept exactly.
- **Search**: query, filter, sort, facets (with facet value search; click a value to
  filter by it), matching strategy, hybrid search with an embedder, ranking scores,
  highlighted matches, similar documents, any other parameter as JSON, and the
  request as `curl`.
- **Settings**: every index setting, edited one by one (lists one entry per line,
  the rest as JSON) or all at once as one JSON; a diff to review before saving; reset
  one setting or all. Settings of newer Meilisearch versions show up as JSON.
  Embedder API keys hidden by Meilisearch are never sent back by accident.
- **Statistics**: sizes, embeddings and the field distribution of an index.
- **Tasks and batches**: filter by status, type, index and UID; details and errors;
  cancel and delete by selection or by filter. Changes made in the app are followed
  until they finish, with a notice when they succeed or fail.
- **API keys**: list, create (actions, indexes, expiry), rename, delete; sign tenant
  tokens locally.
- **Operations**: dumps, snapshots, export to another Meilisearch, experimental
  features, webhooks, network settings, log level, Prometheus metrics, task queue
  compaction.
- **Request console**: any method and path with every route of the API to pick from,
  JSON, NDJSON or CSV bodies, status, headers and timing of the answer, history,
  and "copy as curl" (the key is left as `$MEILI_API_KEY`).
- **SSH jump hosts**: log in with the SSH agent, a key file or a password. The first
  connection shows the host key fingerprint for you to confirm.
- **Read-only connections** for production: only reading requests (GET and searches)
  are sent, in the interface, the console and the backend.
- **Adjustable layout**: drag the edges of the connection list, the navigation column
  and the side panel (double-click an edge to reset it), or hide the connection list.
- **Connections close when you are done**: with the disconnect button, or by themselves
  after 30 minutes without use.
- **Light, dark or system theme**, and **English, Simplified Chinese and Traditional Chinese**.
- Native builds for **macOS (Intel and Apple silicon), Windows and Linux**, around 10–20 MB.

### Meilisearch versions

Tested with **every minor version from Meilisearch 1.20 to 1.60** (the newest patch release of each, 41 versions; the regular test run uses 1.20, 1.57 and 1.60). The app reads the server version
and its experimental features when it connects and offers what the server supports;
features that need a newer version or an experimental feature say so. Routes the app
does not know yet can always be sent from the request console. Meilisearch Cloud's
project management API is not covered (the search engine API of Cloud projects is).

### API calls and where they are

| API | In the app |
|-----|------------|
| `/health`, `/version`, `/stats` | the header and *Overview* |
| `/indexes`, `/indexes/{uid}`, `/swap-indexes`, `…/compact` | the index list, *Index* menu |
| `…/documents`, `…/documents/fetch`, `…/delete`, `…/delete-batch`, `…/edit` | *Documents* tab |
| `…/search`, `…/facet-search`, `…/similar` | *Search* tab |
| `…/settings` and every `…/settings/*` | *Settings* tab |
| `…/stats` of an index | *Statistics* tab |
| `/tasks`, `/tasks/cancel`, `/batches` | *Tasks* |
| `/keys` | *API keys* (tenant tokens are signed in the app) |
| `/dumps`, `/snapshots`, `/export`, `/experimental-features`, `/webhooks`, `/network`, `/logs/stderr`, `/metrics`, `/tasks/compact` | *Operations* |
| `/multi-search`, `/chats`, `/dynamic-search-rules`, anything else | *Request console* |

## Installation

Download the package for your system from the [Releases](../../releases) page.

| System | Package | Notes |
|--------|---------|-------|
| macOS (Apple silicon) | `msm-<version>-darwin-arm64.zip` | Unzip and move the app to Applications. The app is not notarized: the first time, right-click it and choose **Open**, or run `xattr -dr com.apple.quarantine "/Applications/Meilisearch Manager.app"`. |
| macOS (Intel) | `msm-<version>-darwin-amd64.zip` | Same as above. |
| Windows 10/11 (x64) | `msm-<version>-windows-amd64.exe` | Uses the WebView2 runtime that ships with Windows 10/11. The binary is unsigned, so SmartScreen may ask once: **More info → Run anyway**. |
| Windows 11 (ARM) | `msm-<version>-windows-arm64.exe` | Same as above. |
| Debian 12+ / Ubuntu 22.04+ | `meilisearch-manager_<version>_amd64.deb`<br>`meilisearch-manager_<version>_arm64.deb` | `sudo apt install ./meilisearch-manager_<version>_<arch>.deb` installs the dependencies and adds a menu entry. Remove with `sudo apt remove meilisearch-manager`. |
| Other Linux | `msm-<version>-linux-amd64`<br>`msm-<version>-linux-arm64` | A single binary. Needs GTK 3, WebKit2GTK 4.1 and glibc 2.34+. Run `chmod +x` once. |

## Configuration

**In the app:** click **+** next to *Connections* to add one, or hover a connection
and click the pencil to edit, duplicate or delete it. **Test** connects with the
entered settings before you save. When editing, leave the API key or a password
empty to keep the stored one: stored secrets are never shown in the app.

![Connection editor](docs/screenshots/conn-editor-en.png)

**In the config file:** connections live in a YAML file that you can also edit by hand
(**Open config file** opens it in your text editor; click **Reload** afterwards). The
app only rewrites the entry you change and keeps your comments. On first start it
writes a commented template here:

| System  | Location |
|---------|----------|
| macOS   | `~/Library/Application Support/meilisearch-manager/config.yaml` |
| Windows | `%AppData%\meilisearch-manager\config.yaml` |
| Linux   | `~/.config/meilisearch-manager/config.yaml` (or `$XDG_CONFIG_HOME/...`) |

Set `MSM_CONFIG=/path/to/config.yaml` to use a different file.

```yaml
connections:
  - name: Local
    url: http://127.0.0.1:7700
    api_key: "masterKey"

  - name: Production
    url: http://10.0.1.20:7700     # as seen from the jump host
    api_key: "..."
    read_only: true
    ssh:
      host: jump.example.com
      user: deploy
      key_file: ~/.ssh/id_ed25519
```

| Field | Required | Description |
|-------|----------|-------------|
| `name` | yes | Display name, unique |
| `url` | yes | `http://` or `https://` address of Meilisearch, with a path if a proxy serves it under one; with `ssh`, as seen from the jump host |
| `api_key` | no | API key sent as `Authorization: Bearer`. Use the master key or an admin key to manage; a search key can browse and search |
| `skip_tls_verify` | no | `true` accepts any HTTPS certificate (self-signed ones) |
| `read_only` | no | `true` sends only reading requests |
| `ssh.host` | with `ssh` | Jump host |
| `ssh.port` | no | Default 22 |
| `ssh.user` | with `ssh` | Login user |
| `ssh.key_file` | for key file login | Private key file |
| `ssh.passphrase` | no | Passphrase of `key_file`, if it is encrypted |
| `ssh.password` | for password login | Password (also answers keyboard-interactive prompts) |

The login method follows from the fields you set, and only that method is used:

| Method | Fields | Uses |
|--------|--------|------|
| SSH agent (default) | neither `key_file` nor `password` | the keys of the SSH agent, then `~/.ssh/id_ed25519`, `id_ecdsa`, `id_rsa` (those without a passphrase). Pick this if `ssh` to the jump host works in your terminal |
| Key file | `key_file` (and `passphrase`) | only that key |
| Password | `password` | only the password |

Setting both `key_file` and `password` is an error. Unknown keys are rejected, so a
typo such as `ulr` is reported instead of being silently ignored. UI preferences
(theme, language) are stored next to the config in `settings.json`.

### SSH host keys

Jump host keys are checked against `~/.ssh/known_hosts` and the app's own
`known_hosts` next to the config file. A key that is in neither is shown with its
fingerprint for you to compare (ask whoever runs the host:
`ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub`); confirmed keys go into the app's
file. A key that differs from the recorded one is refused; remove the old line from
`known_hosts` once you know why it changed.

> **Security:** API keys, passwords and passphrases are stored in plain text in the
> config file, readable only by your user (mode 0600). Use keys with only the actions
> you need, `read_only` for servers you only look at, and never commit the file.

## Keyboard shortcuts

| Action | Shortcut |
|--------|----------|
| Open a document or task | Click |
| Send the console request, submit an editor | Ctrl/⌘ + Enter |
| Hide / show the connection list | Ctrl/⌘ + B |
| Refresh | F5, Ctrl/⌘ + R |
| Confirm / close a dialog, close the side panel | Enter / Esc |

## Building from source

Requirements: Go 1.27+ and the [Wails](https://wails.io) CLI v2.17.2. There is no
frontend build step: the UI is plain HTML, CSS and JavaScript with a vendored copy
of Alpine.js, so Node.js is not needed.

```sh
go install github.com/wailsapp/wails/v2/cmd/wails@v2.17.2
wails dev                                   # run with live reload
scripts/build.sh                            # release packages into dist/
```

- **macOS** builds both architectures with `scripts/build.sh darwin` (Xcode command line tools required).
- **Windows** builds can be cross-compiled from macOS or Linux (`scripts/build.sh windows`).
- **Linux** builds need `libgtk-3-dev` and `libwebkit2gtk-4.1-dev`, plus `-tags webkit2_41`.

No Go on your machine? Every script falls back to a Docker image with the full
toolchain: `scripts/dev.sh <command>` runs any command inside it, and
`scripts/build.sh` on Linux produces the Linux and Windows packages that way.
macOS packages can only be built on a Mac; the GitHub Actions workflow
([`.github/workflows/build.yml`](.github/workflows/build.yml)) builds every package
(macOS, Windows and Linux, each for x86-64 and ARM64) on every push and attaches
them to a release for every `v*` tag.

## Development

```sh
scripts/test.sh                 # all tests: unit, integration, UI (Meilisearch 1.57, 1.20, 1.60 and an SSH server in Docker)
scripts/dev.sh go test ./...    # unit tests only
scripts/build.sh linux && scripts/gui-smoke.sh /tmp/shots   # screenshot the real app on Xvfb
```

```
main.go, app.go, api.go, ops.go, errors.go, settings.go   Wails bindings
internal/meili       HTTP client, read-only routes, file splitting for imports
internal/tunnel      SSH jump host: auth, known_hosts, reconnects
internal/config      config file: locate, parse, validate, edit in place
internal/i18n        backend messages in zh-CN / zh-TW / en
frontend/            index.html, app.js + views-*.js (Alpine.js), json.js (lossless JSON),
                     routes.js (API routes), format.js, i18n.js, icons.js, style.css
scripts/             build, test, sample data and screenshot helpers
```

See [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request.

## Known limitations

- Changes are tasks in Meilisearch: the app shows them as enqueued and tells you when
  they finish; until then searches still see the old state.
- Exports page through the documents with offsets, which gets slower for very large
  indexes (millions of documents).
- One jump host per connection; `ProxyJump` chains and `~/.ssh/config` are not read.
  The SSH agent is not used on Windows.
- Streaming routes (`/logs/stream`, `/tasks/stream`) can be opened in the console,
  which shows what arrived when you stop them.

## License

[MIT](LICENSE). Third-party components and their licenses are listed in
[THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt). Meilisearch is a trademark of
Meili SAS; this project is not affiliated with it.
