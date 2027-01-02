#!/bin/sh
# Starts Valkey with its passwords and users from the compose secret files (U3-07), never from argv or the
# environment. Role main (the queue and session server) gets the default user plus bos-api, bos-worker,
# bos-workspace and bos-portal; role oidc (login state) gets the default user plus bos-workspace and bos-portal.
# The default user (requirepass) keeps full rights: healthchecks, host-run dev apps and backup tooling use it.
# A later unit that adds a key prefix adds it to the user lines below and to tools/policy/valkey-acl.test.mjs.
# VALKEY_START_DRY_RUN=1 prints the config instead of starting; it refuses to run without VALKEY_START_SECRETS_DIR,
# so it never prints the real secrets.
set -eu

role=${1:-}
case $role in
  main | oidc) ;;
  *)
    echo 'valkey-start: usage: valkey-start.sh <main|oidc> [server flags]' >&2
    exit 2
    ;;
esac
shift

dir=${VALKEY_START_SECRETS_DIR:-/run/secrets}
if [ "${VALKEY_START_DRY_RUN:-}" = 1 ] && [ -z "${VALKEY_START_SECRETS_DIR:-}" ]; then
  echo 'valkey-start: a dry run needs VALKEY_START_SECRETS_DIR (it prints the passwords)' >&2
  exit 2
fi

# read_secret <name> <hex|any>: prints the secret file's content; exits 1 (naming the key, never the value) when it is
# empty or, for hex, has a character outside 0-9a-f.
read_secret() {
  value=$(cat "$dir/$1" 2>/dev/null) || value=
  if [ -z "$value" ]; then
    echo "valkey-start: $1 is empty; set $(printf %s "$1" | tr '[:lower:]' '[:upper:]') in .env (make-dev-env.sh adds it)" >&2
    exit 1
  fi
  if [ "$2" = hex ]; then
    case $value in
      *[!0-9a-f]*)
        echo "valkey-start: $1 must be lowercase hex" >&2
        exit 1
        ;;
    esac
  fi
  printf %s "$value"
}

# One statement each, so set -e stops on a failed read.
pw=$(read_secret valkey_password any)
ws=$(read_secret valkey_workspace_password hex)
pt=$(read_secret valkey_portal_password hex)
if [ "$role" = main ]; then
  api=$(read_secret valkey_api_password hex)
  worker=$(read_secret valkey_worker_password hex)
fi

# INFO: ioredis sends it for its ready check, and it is in @dangerous. SCRIPT FLUSH and KILL and FUNCTION take no key,
# so a key pattern cannot keep one app from wiping another's loaded scripts. SCRIPT DEBUG SYNC blocks the whole server.
# SCAN, RANDOMKEY and DBSIZE show every app's key names or count; no app needs them (BullMQ pages with HSCAN and SSCAN).
# CLIENT TRACKING (broadcast mode) sends other apps' changed key names, PUBSUB lists every channel; no app uses either.
rights='nocommands +@all -@dangerous +info -script|flush -script|kill -script|debug -function -scan -randomkey -dbsize -client|tracking -pubsub'
conf=$(
  printf '%s\n' "requirepass $pw"
  if [ "$role" = main ]; then
    printf '%s\n' "user bos-api on resetpass >$api resetkeys ~bull:* ~bos:* ~t:* ~dl:* resetchannels &bull:* &bos:* $rights (+exists +ttl ~ws:sess:* ~pt:sess:*)"
    printf '%s\n' "user bos-worker on resetpass >$worker resetkeys ~bull:* ~bos:* ~t:* ~dl:* resetchannels &bull:* &bos:* $rights"
    printf '%s\n' "user bos-workspace on resetpass >$ws resetkeys ~ws:* ~bos:sessions:* ~bos:sess-revoked:* %R~bos:sign-out:* %R~bos:valkey-instance %R~bos:diag:policy:* resetchannels $rights"
    printf '%s\n' "user bos-portal on resetpass >$pt resetkeys ~pt:* ~bos:sessions:* ~bos:sess-revoked:* %R~bos:sign-out:* %R~bos:valkey-instance %R~bos:diag:policy:* resetchannels $rights"
  else
    printf '%s\n' "user bos-workspace on resetpass >$ws resetkeys ~ws:* resetchannels $rights"
    printf '%s\n' "user bos-portal on resetpass >$pt resetkeys ~pt:* resetchannels $rights"
  fi
)

if [ "${VALKEY_START_DRY_RUN:-}" = 1 ]; then
  printf '%s' "$conf"
  exit 0
fi

# A here-document, not a pipe: a pipe would keep this shell running next to Valkey.
exec docker-entrypoint.sh valkey-server - "$@" <<EOF
$conf
EOF
