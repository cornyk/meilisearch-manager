# Agent notes

Desktop manager for Meilisearch. Go + Wails v2 backend, plain HTML/CSS/JS frontend
(Alpine.js, no build step). See README.md for the user view and CONTRIBUTING.md for
the PR checklist.

## Commands (verified)

| Task | Command |
|------|---------|
| Unit tests | `scripts/dev.sh go test ./...` |
| All tests incl. integration (Docker: Meilisearch 1.57/1.20/1.60 + SSH jump host) | `scripts/test.sh` (or `scripts/test.sh ./internal/x/ -run Name`) |
| Vet / format | `scripts/dev.sh go vet ./...`, `scripts/dev.sh gofmt -l .` |
| Linux + Windows packages | `scripts/build.sh` (on Linux, via Docker): Linux amd64/arm64 binaries and .deb, Windows amd64/arm64 |
| macOS packages | `scripts/build.sh darwin` (macOS only) or the GitHub Actions workflow |
| GUI screenshots on Xvfb | `scripts/build.sh linux && scripts/gui-smoke.sh <dir> [scripts/gui-steps/readme.sh]` |
| Sample data | `scripts/seed.sh <url> <master key>` |
| Third-party notices | `scripts/gen-notices.sh` |

`scripts/dev.sh` runs commands in the `msm-dev` image (Go 1.27, Wails CLI, GTK/WebKit2GTK 4.1)
and sets `-tags=webkit2_41`. linux/arm64 is cross-compiled in `msm-dev-arm64`
(`build/docker/Dockerfile.arm64`). The SSH jump host comes from `build/docker/test`
(Alpine OpenSSH; `PerSourcePenalties no`, or the wrong-password tests make sshd
refuse the following connections); Meilisearch from the official images, started
with `MEILI_MAX_INDEXING_THREADS=4` and `MEILI_MAX_INDEXING_MEMORY=1GiB` (1.20 never
finishes indexing on hosts with many cores otherwise).

## Layout

- `main.go` – Wails setup; `app.go` config, connections, host keys; `api.go` `Call`
  (JSON in, JSON text out), server info, the request console; `ops.go` import/export
  with progress events, tenant tokens; `errors.go` user-facing errors; `settings.go`
  theme/language.
- `internal/meili` – HTTP client (`Send` raw, `Call` JSON with `*APIError`), `ReadOnly`
  (the routes allowed on read-only connections), `Split` (JSON/NDJSON/CSV files into
  request-sized chunks).
- `internal/tunnel` – SSH jump host (x/crypto/ssh), known_hosts, keep-alive, reconnect;
  `TargetError` when the jump host cannot reach the target.
- `internal/config` – strict YAML parsing; `edit.go` rewrites single entries of the
  node tree (keeps comments, never returns the API key or passwords).
- `internal/i18n` – backend messages; `frontend/i18n.js` – UI strings. Keep zh-CN, zh-TW
  and en in sync; tests check keys and argument counts (also for `tr(err, key, …)`).
- `frontend/` – `app.js` (core: connections, layout, task tracking, modals) mixes in
  `views-index.js` (documents, search, settings, stats) and `views-server.js`
  (overview, tasks, keys, operations, console); `json.js` parses JSON losslessly
  (`BigNum`, `__raw`); `routes.js` lists the API routes (from the OpenAPI file).

## Conventions

- Code comments in English. User-visible text always through i18n.
- Nothing may write to a server unless the user asked for that change.
- Secrets never reach the frontend (`ConnInfo` and `config.Form` carry none).
- Answers are parsed with `parseJSON` (never `JSON.parse`) so large IDs survive.
- Component method names must not shadow `Object.prototype` (`valueOf`, `toString`, …):
  Alpine resolves those from the prototype in templates.
- Errors shown to users go through `apiError`/`tr` in `errors.go`.
