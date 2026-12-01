#!/usr/bin/env bash
# The one compose invocation for an unpacked release bundle. Every production step in RELEASE.md runs through it:
#   export BOS_ENV_FILE=/etc/bos/bos.env
#   scripts/bos-dc.sh --profile core up -d --wait
# It runs exactly
#   docker compose --env-file "$BOS_ENV_FILE" -f <bundle>/compose/compose.yaml -f <bundle>/compose/compose.prod.yaml \
#     -f <bundle>/compose/compose.edge.yaml -f <bundle>/compose/compose.release.yaml "$@"
# with absolute -f paths, so it works from any working directory. It adds no profile: each step names its own, so a
# command never starts more than that step asks for.
# BOS_ENV_FILE is required and must be mode 0600 or stricter: production keeps it outside the bundle (the next
# release replaces the bundle), and it holds every secret.
# Bundle only: in a repository checkout (infra/scripts/bos-dc.sh, no compose/compose.release.yaml) it refuses, because
# there the images are not pinned. Dev uses compose.dev.yaml through pnpm instead.
set -euo pipefail

die() {
  echo "bos-dc: $*" >&2
  exit 2
}

bundle=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)
compose_dir=$bundle/compose
[ -f "$compose_dir/compose.release.yaml" ] ||
  die "no compose/compose.release.yaml in $bundle: run this from an unpacked release bundle (scripts/bos-dc.sh), not from a repository checkout"

[ -n "${BOS_ENV_FILE:-}" ] ||
  die "BOS_ENV_FILE is not set: export BOS_ENV_FILE=<path of the production env file> (mode 0600, outside the bundle)"
[ -f "$BOS_ENV_FILE" ] || die "BOS_ENV_FILE=$BOS_ENV_FILE is not a file"
[ -r "$BOS_ENV_FILE" ] || die "BOS_ENV_FILE=$BOS_ENV_FILE is not readable by $(id -un): run as its owner"
# -L: a symlink's own mode is always 777; the file it points at is what holds the secrets.
mode=$(stat -L -c %a "$BOS_ENV_FILE")
((8#$mode & 8#077)) &&
  die "BOS_ENV_FILE=$BOS_ENV_FILE has mode $mode: it holds every secret, so group and others must have no access (chmod 600)"

exec docker compose --env-file "$BOS_ENV_FILE" \
  -f "$compose_dir/compose.yaml" \
  -f "$compose_dir/compose.prod.yaml" \
  -f "$compose_dir/compose.edge.yaml" \
  -f "$compose_dir/compose.release.yaml" \
  "$@"
