# Security policy

## Reporting a vulnerability

Please **do not** open a public issue for security problems. Use GitHub's
[private vulnerability reporting](../../security/advisories/new) instead, and include
the steps to reproduce and the affected version. You should get a reply within a week.

## How the app handles credentials and servers

- API keys, SSH passwords and key passphrases are kept in the local config file only.
  The API key is sent only to the Meilisearch server of its connection (never to a
  redirect target: redirects are not followed), SSH secrets only to its jump host.
- Stored secrets never travel back to the UI layer: the connection editor shows
  empty fields ("leave empty to keep"), and duplicating or testing a connection
  reuses the stored values inside the backend. "Copy as curl" writes
  `$MEILI_API_KEY` instead of the key.
- The API keys *listed* on the API keys page are shown because managing them is the
  point of that page; they are masked until you reveal them.
- The config file is created and rewritten with mode `0600`, through a temporary file
  that replaces it atomically. The app does not encrypt the file; protect it like any
  other secret.
- Jump host keys are verified against `~/.ssh/known_hosts` and the app's own
  `known_hosts`. An unknown key is only trusted after the user confirms its
  fingerprint; a changed key is always refused.
- Without a jump host and with an `http://` URL, requests (and the API key) travel in
  plain text; use HTTPS or SSH for anything but a trusted network. `skip_tls_verify`
  turns off certificate checks and should only be used for self-signed certificates
  you control.
- Browsing and refreshing never change a server. Read-only connections refuse every
  request that is not a GET or a search, in the backend as well as in the UI.
- Documents and answers are only displayed, never executed: the UI escapes them
  before showing them. Tenant tokens are signed locally; the signing key never leaves
  the app except as the HMAC signature.
