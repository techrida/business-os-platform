#!/usr/bin/env bash
# Days left on the two long-lived ZITADEL tokens of a production install. Never reads or prints a token.
#
#   BOS_ENV_FILE=/etc/bos/bos.env scripts/token-expiry.sh
#
# Login client token: ZITADEL_LOGIN_CLIENT_PAT_EXPIRATION in $BOS_ENV_FILE.
# Provisioner token:  ZITADEL_PROVISIONER_TOKEN_EXPIRES in <BOS_ZITADEL_ENV_DIR, else BOS_RUNTIME_DIR>/zitadel-api.env.
# Exit 0: both have 30 days or more. Exit 1: one has fewer than 30 days or has expired. Exit 2: a file, key or
# date is missing or unreadable. BOS_NOW (RFC 3339) replaces the clock, for the tests.
# Renewal: RELEASE.md, "Tokens that expire".
set -euo pipefail

RENEW_DAYS=30
fail() { echo "[token-expiry] $*" >&2; exit 2; }

[[ -n "${BOS_ENV_FILE:-}" ]] || fail "set BOS_ENV_FILE to the install's env file"
[[ -r "$BOS_ENV_FILE" ]] || fail "cannot read $BOS_ENV_FILE"

# The value of the last exact KEY= line, without the key and one pair of surrounding quotes. The files hold secrets
# and values a shell would expand, so they are read as text: never source or eval them. The whole key plus `=` is
# matched, so ZITADEL_PROVISIONER_TOKEN_EXPIRES never picks up the ZITADEL_PROVISIONER_TOKEN line.
read_key() {
  local file=$1 key=$2 value
  # `|| true`: under `set -euo pipefail` a grep with no match would end the script with exit 1, which reads as
  # "renew", before the caller can name the missing key.
  value=$({ grep -E "^${key}=" "$file" || true; } | tail -n 1)
  [[ -n "$value" ]] || return 0
  value=${value#"$key="}
  # One pair of surrounding quotes: make-prod-env.sh single-quotes the two directory keys, double quotes are common
  # in hand-edited files.
  if [[ $value == \'*\' ]]; then
    value=${value#\'}
    value=${value%\'}
  elif [[ $value == \"*\" ]]; then
    value=${value#\"}
    value=${value%\"}
  fi
  printf '%s\n' "$value"
}

login_exp=$(read_key "$BOS_ENV_FILE" ZITADEL_LOGIN_CLIENT_PAT_EXPIRATION)
[[ -n "$login_exp" ]] || fail "ZITADEL_LOGIN_CLIENT_PAT_EXPIRATION is not set in $BOS_ENV_FILE"

env_dir=$(read_key "$BOS_ENV_FILE" BOS_ZITADEL_ENV_DIR)
[[ -n "$env_dir" ]] || env_dir=$(read_key "$BOS_ENV_FILE" BOS_RUNTIME_DIR)
[[ -n "$env_dir" ]] || fail "neither BOS_ZITADEL_ENV_DIR nor BOS_RUNTIME_DIR is set in $BOS_ENV_FILE"
api_env="$env_dir/zitadel-api.env"
[[ -r "$api_env" ]] || fail "cannot read $api_env (run as the user that owns it)"

prov_exp=$(read_key "$api_env" ZITADEL_PROVISIONER_TOKEN_EXPIRES)
[[ -n "$prov_exp" ]] || fail "ZITADEL_PROVISIONER_TOKEN_EXPIRES is not set in $api_env"

now=$(date -u -d "${BOS_NOW:-now}" +%s) || fail "BOS_NOW is not a date"

# One line per token: the label, the key and the days left, never the value. Whole days, rounded toward zero.
status=0
report() {
  local label=$1 key=$2 value=$3 exp days day
  exp=$(date -u -d "$value" +%s) || fail "$key is not a date"
  days=$(( (exp - now) / 86400 ))
  day=$(date -u -d "@$exp" +%F)
  if (( exp <= now )); then
    echo "EXPIRED $label ($key): expired on $day. Renew it now: RELEASE.md, \"Tokens that expire\"."
    status=1
  elif (( days >= RENEW_DAYS )); then
    echo "ok     $label ($key): expires $day, $days days left"
  else
    echo "RENEW  $label ($key): expires $day, $days days left. Renew it now: RELEASE.md, \"Tokens that expire\"."
    status=1
  fi
}

report "login client token" ZITADEL_LOGIN_CLIENT_PAT_EXPIRATION "$login_exp"
report "provisioner token" ZITADEL_PROVISIONER_TOKEN_EXPIRES "$prov_exp"
exit "$status"
