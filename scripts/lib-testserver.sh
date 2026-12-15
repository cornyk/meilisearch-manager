# shellcheck shell=bash
# Shared helper: start throw-away test servers on a private Docker network.
#   start_test_servers <network> <name prefix> <key dir>
# Starts Meilisearch in the versions of MEILI_VERSIONS (<prefix>-meili-<n>:7700,
# master key $MEILI_KEY) and an SSH jump host (<prefix>-ssh:22) that accepts the
# user "jump" with the password jump-password or the key <key dir>/id_ed25519
# (created here). Meilisearch is only reachable on the network, so tests that go
# "through the jump host" really do.
# Sets MEILI_URLS (comma separated, same order as MEILI_VERSIONS), SSH_ADDR,
# SSH_USER, SSH_PASSWORD, SSH_KEY and registers an EXIT trap that removes the
# containers and the network.
TEST_IMAGE=msm-testserver:latest
# The versions in use (1.20 and 1.57) and the newest one tested.
MEILI_VERSIONS="${MEILI_VERSIONS:-v1.57.0 v1.20.0 v1.60.1}"
# shellcheck disable=SC2034 # used by the scripts that source this file
MEILI_KEY=msm-test-master-key-0123456789
# shellcheck disable=SC2034
SSH_USER=jump
# shellcheck disable=SC2034
SSH_PASSWORD=jump-password

start_test_servers() {
  local net="$1" name="$2" keydir="$3" root i v urls=""
  root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
  # Globals: the EXIT trap runs after this function has returned.
  _TS_NET="$net" _TS_NAME="$name"
  _ts_cleanup() {
    docker ps -aq --filter "name=^$_TS_NAME-" | xargs -r docker rm -f >/dev/null 2>&1 || true
    docker network rm "$_TS_NET" >/dev/null 2>&1 || true
  }
  trap _ts_cleanup EXIT
  _ts_cleanup
  if ! docker image inspect "$TEST_IMAGE" >/dev/null 2>&1; then
    docker build -q -t "$TEST_IMAGE" "$root/build/docker/test" >/dev/null
  fi
  docker network create "$net" >/dev/null

  mkdir -p "$keydir"
  rm -f "$keydir/id_ed25519" "$keydir/id_ed25519.pub"
  # As root (ssh-keygen refuses to run as a user the container does not know,
  # such as the CI runner's), then hand the files to the calling user.
  docker run --rm -v "$keydir":/k "$TEST_IMAGE" sh -c \
    "ssh-keygen -q -t ed25519 -N '' -C msm-test -f /k/id_ed25519 && chown $(id -u):$(id -g) /k/id_ed25519 /k/id_ed25519.pub"
  i=0
  for v in $MEILI_VERSIONS; do
    i=$((i + 1))
    # Bounded indexing threads and memory: on hosts with many cores and much
    # memory, Meilisearch 1.20 never finishes indexing otherwise.
    docker run -d --name "$name-meili-$i" --network "$net" -e MEILI_MASTER_KEY="$MEILI_KEY" \
      -e MEILI_NO_ANALYTICS=true -e MEILI_ENV=development -e MEILI_MAX_INDEXING_THREADS=4 \
      -e MEILI_MAX_INDEXING_MEMORY=1GiB "getmeili/meilisearch:$v" >/dev/null
    urls="$urls${urls:+,}http://$name-meili-$i:7700"
  done
  docker run -d --name "$name-ssh" --network "$net" -v "$keydir/id_ed25519.pub":/tmp/key.pub:ro "$TEST_IMAGE" sh -c \
    'install -o jump -m 600 /tmp/key.pub /home/jump/.ssh/authorized_keys && exec /usr/sbin/sshd -D -e' >/dev/null

  echo "Waiting for the test servers..."
  local wait="nc -z $name-ssh 22"
  for u in ${urls//,/ }; do wait="$wait && curl -sf $u/health >/dev/null"; done
  if ! docker run --rm --network "$net" "$TEST_IMAGE" sh -c \
    "for i in \$(seq 60); do $wait && exit 0; sleep 1; done; exit 1"; then
    echo "test servers did not start" >&2
    docker logs "$name-ssh" 2>&1 | tail -20 >&2
    return 1
  fi
  # shellcheck disable=SC2034 # used by the scripts that source this file
  MEILI_URLS="$urls" SSH_ADDR="$name-ssh:22" SSH_KEY="$keydir/id_ed25519"
}
