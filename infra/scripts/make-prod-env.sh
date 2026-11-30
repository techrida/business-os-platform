#!/usr/bin/env bash
# Create or complete a production .env for compose.yaml + compose.prod.yaml, with fresh random secrets.
#   - Every secret is generated here; none is ever printed (only key names are).
#   - Re-running is safe: a key that already has a value is kept as it is. Only missing or empty keys are filled,
#     so flags only matter for keys the file does not have yet.
#   - The file is mode 0600 after every run, written through a temp file in the same directory.
#   - The runtime directory (edge CA + bootstrap outputs) is created as the caller, mode 0700, and stored as an
#     absolute path, so compose resolves it the same from any working directory.
# Never writes the dev-only keys SMTP_ALLOW_PLAINTEXT, BOS_DEV_LOGIN_RATE_LIMIT or BOS_DEV_PERSONAS_FILE.
#
# Usage (repo root):
#   bash infra/scripts/make-prod-env.sh --smtp-url 'smtps://user:pass@smtp.example.com:465' [--out .env] ...
# Flags (defaults in brackets):
#   --out <path> [.env]                    --entry-host <host> [bos.techrida.com]
#   --auth-host <host> [auth.bos.techrida.com]      --app-host <host> [app.bos.techrida.com]
#   --api-host <host> [api.bos.techrida.com]        --portal-host <host> [portal.bos.techrida.com]
#   --mail-host <host> [mail.bos.techrida.com]      --bind-addr <addr> [127.0.0.1]
#   --https-port <port> [8443]             --trusted-proxies <cidrs> ['127.0.0.1/8 ::1/128']
#   --runtime-dir <dir> [./runtime]        --pat-expiration <rfc3339> [30 days from now, UTC midnight]
#   --smtp-url <url> [empty: compose refuses to start until it is set]
#   --mail-from <addr> ['Business OS <no-reply@bos.techrida.com>']
#   --admin-username <name> [bootstrap-admin@bos.techrida.com]
set -euo pipefail
umask 077

out=.env
entry_host=bos.techrida.com
auth_host=auth.bos.techrida.com
app_host=app.bos.techrida.com
api_host=api.bos.techrida.com
portal_host=portal.bos.techrida.com
mail_host=mail.bos.techrida.com
bind_addr=127.0.0.1
https_port=8443
trusted_proxies='127.0.0.1/8 ::1/128'
runtime_dir=./runtime
pat_expiration=
smtp_url=
mail_from='Business OS <no-reply@bos.techrida.com>'
admin_username=bootstrap-admin@bos.techrida.com

die() {
  echo "make-prod-env: $*" >&2
  exit 2
}

while [ $# -gt 0 ]; do
  flag=$1
  [ $# -ge 2 ] || die "missing value for $flag"
  case $flag in
    --out) out=$2 ;;
    --entry-host) entry_host=$2 ;;
    --auth-host) auth_host=$2 ;;
    --app-host) app_host=$2 ;;
    --api-host) api_host=$2 ;;
    --portal-host) portal_host=$2 ;;
    --mail-host) mail_host=$2 ;;
    --bind-addr) bind_addr=$2 ;;
    --https-port) https_port=$2 ;;
    --trusted-proxies) trusted_proxies=$2 ;;
    --runtime-dir) runtime_dir=$2 ;;
    --pat-expiration) pat_expiration=$2 ;;
    --smtp-url) smtp_url=$2 ;;
    --mail-from) mail_from=$2 ;;
    --admin-username) admin_username=$2 ;;
    *) die "unknown flag $flag" ;;
  esac
  shift 2
done

command -v openssl >/dev/null || die "openssl is required"
[[ $https_port =~ ^[0-9]+$ ]] || die "--https-port must be a number"

if [ -z "$pat_expiration" ]; then
  # GNU date first, then BSD date.
  pat_expiration=$(date -u -d '+30 days' +%Y-%m-%dT00:00:00Z 2>/dev/null ||
    date -u -v+30d +%Y-%m-%dT00:00:00Z)
fi
[[ $pat_expiration =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$ ]] ||
  die "--pat-expiration must be RFC 3339 UTC, e.g. 2027-01-01T00:00:00Z"

mkdir -p "$runtime_dir"
chmod 700 "$runtime_dir"
runtime_dir=$(cd "$runtime_dir" && pwd -P)

hex() { openssl rand -hex "$1"; }
b64() { openssl rand -base64 32; }

# Existing values, keyed by name. Read line by line and split on the first `=` only (base64 ends in `=`); the
# file is never sourced.
declare -A have=()
existing=()
if [ -f "$out" ]; then
  while IFS= read -r line || [ -n "$line" ]; do
    existing+=("$line")
    if [[ $line =~ ^([A-Za-z_][A-Za-z0-9_]*)=(.*)$ ]]; then
      have[${BASH_REMATCH[1]}]=${BASH_REMATCH[2]}
    fi
  done <"$out"
fi

# Keys in the order a fresh file lists them. A value is generated only when the key is missing or empty.
declare -A want=()
order=()
set_key() {
  order+=("$1")
  want[$1]=$2
}
quoted() { printf '"%s"' "$1"; }

set_key ENTRY_HOST "$entry_host"
set_key AUTH_HOST "$auth_host"
set_key APP_HOST "$app_host"
set_key API_HOST "$api_host"
set_key PORTAL_HOST "$portal_host"
set_key MAIL_HOST "$mail_host"
set_key CADDY_TLS internal
set_key BIND_ADDR "$bind_addr"
set_key CADDY_HTTPS_PORT "$https_port"
set_key CADDY_TRUSTED_PROXIES "$(quoted "$trusted_proxies")"
set_key BOS_RUNTIME_DIR "$runtime_dir"
set_key BOS_CA_CERT_PATH "$runtime_dir/caddy-root.crt"
set_key BOS_ZITADEL_ENV_DIR "$runtime_dir"
set_key SMTP_URL "$smtp_url"
set_key MAIL_FROM "$(quoted "$mail_from")"
set_key ZITADEL_ADMIN_USERNAME "$admin_username"
set_key ZITADEL_PAT_EXPIRATION "$pat_expiration"
set_key SESSION_ENC_KEY_ID k1
set_key PORTAL_SESSION_ENC_KEY_ID p1

# Secrets: a generator per key, run only when the key needs a value. Hex wherever the value sits in a URL.
# ZITADEL_MASTERKEY must be exactly 32 characters (hex 16).
secret_keys=(
  POSTGRES_PASSWORD BOS_DB_OWNER_PASSWORD BOS_DB_APP_PASSWORD ZITADEL_DB_PASSWORD
  PGBACKREST_REPO1_CIPHER_PASS RESTIC_PASSWORD VALKEY_PASSWORD ZITADEL_MASTERKEY
  ZITADEL_ADMIN_PASSWORD ZITADEL_LOGIN_COOKIE_SECRET DOCS_LINK_SECRET FIELD_ENC_KEYS
  SESSION_ENC_KEY PORTAL_SESSION_ENC_KEY POSTAL_WEBHOOK_SECRET
)
generate() {
  case $1 in
    POSTGRES_PASSWORD | BOS_DB_OWNER_PASSWORD | BOS_DB_APP_PASSWORD | ZITADEL_DB_PASSWORD | ZITADEL_MASTERKEY)
      hex 16 ;;
    PGBACKREST_REPO1_CIPHER_PASS | RESTIC_PASSWORD | VALKEY_PASSWORD | ZITADEL_LOGIN_COOKIE_SECRET | DOCS_LINK_SECRET | POSTAL_WEBHOOK_SECRET)
      hex 32 ;;
    ZITADEL_ADMIN_PASSWORD) printf 'Bos-%s-Aa1#' "$(hex 8)" ;;
    FIELD_ENC_KEYS) printf 'k1:%s' "$(b64)" ;;
    SESSION_ENC_KEY | PORTAL_SESSION_ENC_KEY) b64 ;;
    *) die "no generator for $1" ;;
  esac
}

added=()
value_for() {
  local key=$1
  if [ -n "${have[$key]:-}" ]; then
    printf '%s' "${have[$key]}"
    return
  fi
  if [ -n "${want[$key]+set}" ]; then
    printf '%s' "${want[$key]}"
  else
    generate "$key"
  fi
}

declare -A final=()
for key in "${order[@]}" "${secret_keys[@]}"; do
  value=$(value_for "$key")
  final[$key]=$value
  # SMTP_URL may stay empty (no default); it is still listed so the operator sees it.
  if [ -z "${have[$key]:-}" ] && [ -n "$value" ]; then added+=("$key"); fi
done

dir=$(dirname "$out")
mkdir -p "$dir"
tmp=$(mktemp "$dir/.env.make-prod.XXXXXX")
trap 'rm -f "$tmp"' EXIT
chmod 600 "$tmp"
{
  declare -A written=()
  if [ ${#existing[@]} -gt 0 ]; then
    # Keep every line of the old file in place; fill the empty managed keys where they stand.
    for line in "${existing[@]}"; do
      if [[ $line =~ ^([A-Za-z_][A-Za-z0-9_]*)= ]] && [ -n "${final[${BASH_REMATCH[1]}]+set}" ]; then
        key=${BASH_REMATCH[1]}
        if [ -z "${written[$key]:-}" ]; then
          printf '%s=%s\n' "$key" "${final[$key]}"
          written[$key]=1
        fi
        continue
      fi
      printf '%s\n' "$line"
    done
  else
    echo '# Business OS production environment, made by infra/scripts/make-prod-env.sh. Mode 0600; never commit it.'
    echo '# Back up ZITADEL_MASTERKEY, PGBACKREST_REPO1_CIPHER_PASS and RESTIC_PASSWORD with it: no backup restores without them.'
  fi
  for key in "${order[@]}" "${secret_keys[@]}"; do
    [ -n "${written[$key]:-}" ] && continue
    printf '%s=%s\n' "$key" "${final[$key]}"
  done
} >"$tmp"
mv -f "$tmp" "$out"
trap - EXIT
chmod 600 "$out"

if [ ${#added[@]} -eq 0 ]; then
  echo "make-prod-env: $out already complete, nothing added"
else
  echo "make-prod-env: $out: set ${added[*]}"
fi
[ -n "${final[SMTP_URL]}" ] ||
  echo "make-prod-env: SMTP_URL is empty; compose.prod.yaml refuses to start until it is set (--smtp-url)" >&2
[ -f "$runtime_dir/caddy-root.crt" ] ||
  echo "make-prod-env: put the edge CA at $runtime_dir/caddy-root.crt before starting the app profile" >&2
