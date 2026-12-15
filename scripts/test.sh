#!/usr/bin/env bash
# Run the tests: unit tests plus integration tests against real Meilisearch
# servers (the versions in MEILI_VERSIONS), reached directly and through an SSH
# jump host (see scripts/lib-testserver.sh).
# Usage: scripts/test.sh                              everything that must pass before a commit or a
#                                                     release: format, vet, all Go and UI tests;
#                                                     skipped tests count as failures
#        scripts/test.sh [packages] <go test flags>   Go tests only (default packages: ./...)
set -euo pipefail
full=0; [ $# -gt 0 ] || full=1
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=scripts/lib-testserver.sh
source "$ROOT/scripts/lib-testserver.sh"

# Packages first (./...), then flags.
if [ "${1:-}" = "" ] || [ "${1#./}" = "$1" ]; then set -- ./... "$@"; fi

KEYS="$ROOT/build/testkeys"
start_test_servers msm-test-net msm-test "$KEYS"

with_servers() {
  MSM_DOCKER_ARGS="--network msm-test-net -e MSM_TEST_MEILI=$MEILI_URLS -e MSM_TEST_MEILI_KEY=$MEILI_KEY \
  -e MSM_TEST_SSH=$SSH_ADDR -e MSM_TEST_SSH_USER=$SSH_USER -e MSM_TEST_SSH_PASSWORD=$SSH_PASSWORD \
  -e MSM_TEST_SSH_KEY=/src/build/testkeys/id_ed25519" \
    "$ROOT/scripts/dev.sh" "$@"
}
if [ "$full" = 1 ]; then
  # shellcheck source=scripts/lib-fulltest.sh
  source "$ROOT/scripts/lib-fulltest.sh"
  full_tests with_servers
else
  with_servers go test "$@"
fi
