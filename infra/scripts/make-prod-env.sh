#!/usr/bin/env bash
# Create or complete a production .env for compose.yaml + compose.prod.yaml, with fresh random secrets.
#   - Every secret is generated here; none is ever printed (only key names are).
#   - Re-running is safe: a key that already has a value is kept as it is. Only missing or empty keys are filled,
#     so flags only matter for keys the file does not have yet.
#   - The file is mode 0600 after every run, written through a temp file in the same directory and synced.
#   - The runtime directory (edge CA + bootstrap outputs) is created as the caller, mode 0700, and stored as an
#     absolute path, so compose resolves it the same from any working directory. It defaults to a directory outside
#     the checkout (so never in a Docker build context); once the .env names one, re-runs reuse it from anywhere.
#   - Operator text that may hold `$`, spaces or quotes (SMTP_URL, MAIL_FROM, CADDY_TRUSTED_PROXIES, the paths, the
#     admin username and the ZITADEL_SMTP_* text) is written single-quoted, which compose reads literally: a `$` in an
#     SMTP password is never interpolated. A value with a single quote, a newline, a carriage return or a trailing
#     backslash is refused, and so is an existing SMTP_URL or ZITADEL_SMTP_PASSWORD with a `$` outside single quotes.
#   - The runtime directory is refused inside this repository checkout, where a `COPY . .` build or a `git add`
#     could pick up its secrets. Run from an unpacked release bundle (scripts/make-prod-env.sh), it is refused
#     inside the bundle instead, which the next release replaces.
#   - The runtime directory holds secrets (the bootstrap's env files). Its path is printed on every run, with a loud
#     warning when it is under $HOME or /home: production keeps it at /var/lib/bos/runtime, made by root with mode
#     0700 (run the script as root with --runtime-dir /var/lib/bos/runtime).
# Never writes the dev-only keys SMTP_ALLOW_PLAINTEXT, BOS_DEV_LOGIN_RATE_LIMIT or BOS_DEV_PERSONAS_FILE, nor
# BOS_FIRST_ADMIN_PASSWORD: the operator adds that for the first bootstrap run and deletes it from the .env after
# --finalize (the bootstrap reads it only when it creates the first admin; see compose.prod.yaml, step 6).
#
# Usage (repo root):
#   bash infra/scripts/make-prod-env.sh --smtp-url-file <path> [--out .env] ...
#   (or run it in a terminal without an SMTP flag: it asks for the URL without echoing it)
# Production, as root, on install day (see --pat-expiration):
#   bash infra/scripts/make-prod-env.sh --runtime-dir /var/lib/bos/runtime --smtp-url-file <path> \
#     --zitadel-smtp-host <host:port> --zitadel-smtp-from <addr> [--zitadel-smtp-user <user> \
#     --zitadel-smtp-password-file <path>] ...
# A plain VPS with nothing in front (standalone mode, public certificates), from an unpacked release bundle:
#   scripts/make-prod-env.sh --mode standalone --acme-email <addr> --allow-any-host --entry-host bos.example.com \
#     --auth-host auth.bos.example.com ... (all six host flags) --runtime-dir /var/lib/bos/runtime ...
# Flags (defaults in brackets):
#   --out <path> [.env]                    --entry-host <host> [bos.techrida.com]
#   --auth-host <host> [auth.bos.techrida.com]      --app-host <host> [app.bos.techrida.com]
#   --api-host <host> [api.bos.techrida.com]        --portal-host <host> [portal.bos.techrida.com]
#   --mail-host <host> [mail.bos.techrida.com]      --bind-addr <addr> [127.0.0.1]
#   --https-port <port> [8443]             --trusted-proxies <cidrs> ['172.30.10.1/32']: the pinned edge
#     network's gateway (compose.prod.yaml), which is the peer Caddy sees for the host edge's connections
#   --runtime-dir <dir> [BOS_RUNTIME_DIR from the existing .env, else ${XDG_STATE_HOME:-~/.local/state}/bos/runtime]:
#     production passes /var/lib/bos/runtime; the default, under the home directory, is for trying things out
#   --pat-expiration <rfc3339> [30 days from now, UTC midnight]: the bootstrap service account's PAT. The 30 days
#     count from this run, not from the first start, so make the .env on install day (the date is printed)
#   --login-pat-expiration <rfc3339> [365 days from now, UTC midnight]: the Login UI's PAT, which stays in use
#   --smtp-url-file <path> [none]: read SMTP_URL (it holds the SMTP password) from the first line of a file; `-`
#     reads it from a piped stdin (refused on a terminal, where it would echo; use the prompt). Without it, a run
#     on a terminal prompts for it (hidden) when the .env has no SMTP_URL yet; otherwise SMTP_URL stays empty and
#     compose refuses to start until it is set.
#   --smtp-url <url> is refused: the password would land in the shell history and the process list.
#   --mail-from <addr> ['Business OS <no-reply@bos.techrida.com>']
#   ZITADEL's own mail (invites, password resets), applied only when the first start creates the ZITADEL instance, so
#   they must be in the .env before that start. Host and sender are required: without them the run is refused.
#   --zitadel-smtp-host <host:port> [none]      --zitadel-smtp-from <addr> [none]
#   --zitadel-smtp-from-name <name> [Business OS]   --zitadel-smtp-tls <true|false> [true]
#   --zitadel-smtp-user <user> [none]
#   --zitadel-smtp-password-file <path> [none]: the SMTP password from the first line of a file; `-` reads a piped
#     stdin (not together with --smtp-url-file -). --zitadel-smtp-password <pw> is refused, as --smtp-url is.
#     The user and the password come both or neither, counting values already in the .env; one alone is refused.
#   --no-zitadel-smtp (no value): write the .env without a ZITADEL mail provider. ZITADEL then sends no invites or
#     password resets until one is added in its console (Instance settings, Email Providers).
#   --admin-username <name> [bootstrap-admin@bos.techrida.com]
#   --allow-any-host (no value): accept host names outside bos.techrida.com. Without it every host (from the flags or
#     the existing .env) must be bos.techrida.com or end in .bos.techrida.com: the Caddyfile sends HSTS with
#     includeSubDomains for a year, which on an apex such as techrida.com would force HTTPS on every techrida.com name.
#     With it, put the hosts under a subdomain kept for Business OS (bos.example.com, auth.bos.example.com ...), never
#     an apex.
#   --mode <edge|proxy|standalone> [BOS_EDGE_MODE from the existing .env, else edge]: where public traffic comes from,
#     read by scripts/bos-dc.sh. edge: the crestiaOS edge on the external Docker network `edge`. proxy: a front proxy
#     you run on this host forwards to BIND_ADDR:CADDY_HTTPS_PORT. standalone: a plain VPS, Caddy owns ports 80 and
#     443 and gets public certificates (needs --acme-email). An existing .env without BOS_EDGE_MODE is edge and stays
#     as it is unless --mode is given; a --mode that differs from BOS_EDGE_MODE in the .env is refused.
#   --acme-email <addr> [CADDY_ACME_EMAIL from the existing .env]: the ACME account email for standalone mode's public
#     certificates (Let's Encrypt, ZeroSSL as the fallback). One address, no spaces or quotes.
set -euo pipefail
umask 077

script_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
# In a repository checkout this script is infra/scripts/make-prod-env.sh. An unpacked release bundle mirrors infra/
# at its own root (compose/, scripts/, caddy/ ...) and has no .git, so there the bundle is one level up, not two.
if [ "$(basename "$(dirname "$script_dir")")" = infra ]; then
  home_dir=$(cd "$script_dir/../.." && pwd -P)
  home_kind='repository checkout'
  export_ca=infra/scripts/export-ca.sh
else
  home_dir=$(cd "$script_dir/.." && pwd -P)
  home_kind='release bundle'
  export_ca=scripts/export-ca.sh
fi

out=.env
entry_host=bos.techrida.com
auth_host=auth.bos.techrida.com
app_host=app.bos.techrida.com
api_host=api.bos.techrida.com
portal_host=portal.bos.techrida.com
mail_host=mail.bos.techrida.com
bind_addr=127.0.0.1
https_port=8443
# The gateway of the edge network compose.prod.yaml pins; keep the two in step.
trusted_proxies='172.30.10.1/32'
runtime_dir=
pat_expiration=
login_pat_expiration=
smtp_url=
smtp_url_file=
mail_from='Business OS <no-reply@bos.techrida.com>'
admin_username=bootstrap-admin@bos.techrida.com
allow_any_host=
edge_mode=
acme_email=
zitadel_smtp_host=
zitadel_smtp_from=
zitadel_smtp_from_name='Business OS'
zitadel_smtp_tls=true
zitadel_smtp_user=
zitadel_smtp_password=
zitadel_smtp_password_file=
no_zitadel_smtp=

die() {
  echo "make-prod-env: $*" >&2
  exit 2
}

# No message ever prints an argument as given: any of them may hold a password, even a flag-shaped one such as a
# stray `--Secret-Pass123`. A flag is named by the part before `=` only, and only when that is one of this script's
# own flags; anything else is "an unexpected argument".
flag_name() {
  case ${1%%=*} in
    --out | --entry-host | --auth-host | --app-host | --api-host | --portal-host | --mail-host | --bind-addr | \
      --https-port | --trusted-proxies | --runtime-dir | --pat-expiration | --login-pat-expiration | \
      --smtp-url | --smtp-url-file | --mail-from | --admin-username | --allow-any-host | --mode | --acme-email | \
      --zitadel-smtp-host | --zitadel-smtp-from | --zitadel-smtp-from-name | --zitadel-smtp-tls | \
      --zitadel-smtp-user | --zitadel-smtp-password | --zitadel-smtp-password-file | --no-zitadel-smtp)
      printf '%s' "${1%%=*}"
      ;;
    *) printf 'an unexpected argument' ;;
  esac
}

while [ $# -gt 0 ]; do
  flag=$1
  name=$(flag_name "$flag")
  # Refused before its value is looked at, in both spellings: by now the URL (with its password) is already in argv
  # and the shell history.
  if [ "$name" = --smtp-url ]; then
    die "--smtp-url is refused: the SMTP password would sit in the shell history and the process list." \
      "Use --smtp-url-file <path>, or run on a terminal without an SMTP flag for a hidden prompt." \
      "Remove the command from your shell history and rotate the SMTP password if it was a real one."
  fi
  if [ "$name" = --zitadel-smtp-password ]; then
    die "--zitadel-smtp-password is refused: the password would sit in the shell history and the process list." \
      "Use --zitadel-smtp-password-file <path> (or - for a piped stdin)." \
      "Remove the command from your shell history and rotate the SMTP password if it was a real one."
  fi
  [ "$name" != 'an unexpected argument' ] ||
    die "an unexpected argument (not shown: it may hold a secret); the flags are listed at the top of this script"
  # Flags take their value as the next argument; --flag=value is refused without echoing the value.
  [[ $flag != *=* ]] || die "$name: pass the value as the next argument (--flag value), not as $name=..."
  if [ "$flag" = --allow-any-host ]; then
    allow_any_host=1
    shift
    continue
  fi
  if [ "$flag" = --no-zitadel-smtp ]; then
    no_zitadel_smtp=1
    shift
    continue
  fi
  [ $# -ge 2 ] || die "missing value for $name"
  # The value itself is never echoed: it may be a password inside a URL.
  [[ $2 != *$'\n'* && $2 != *$'\r'* ]] || die "the value of $name contains a newline"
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
    --login-pat-expiration) login_pat_expiration=$2 ;;
    --smtp-url-file) smtp_url_file=$2 ;;
    --mail-from) mail_from=$2 ;;
    --admin-username) admin_username=$2 ;;
    --mode) edge_mode=$2 ;;
    --acme-email) acme_email=$2 ;;
    --zitadel-smtp-host) zitadel_smtp_host=$2 ;;
    --zitadel-smtp-from) zitadel_smtp_from=$2 ;;
    --zitadel-smtp-from-name) zitadel_smtp_from_name=$2 ;;
    --zitadel-smtp-tls) zitadel_smtp_tls=$2 ;;
    --zitadel-smtp-user) zitadel_smtp_user=$2 ;;
    --zitadel-smtp-password-file) zitadel_smtp_password_file=$2 ;;
    *) die "unknown flag $name" ;;
  esac
  shift 2
done

smtp_flag='the SMTP URL'
if [ -n "$smtp_url_file" ]; then
  smtp_flag=--smtp-url-file
  # $(...) drops the trailing newlines; one trailing CR (a CRLF file) is dropped too. Never echoed. `-` reads fd 0
  # directly: opening /dev/stdin fails when stdin is a socket.
  if [ "$smtp_url_file" = - ]; then
    # From a terminal, cat would echo the URL as it is typed: only a pipe or a redirect is accepted here.
    [ ! -t 0 ] || die "--smtp-url-file - reads a pipe, not a terminal (typing would echo the password);" \
      "run without an SMTP flag for the hidden prompt, or pipe the URL in"
    smtp_url=$(cat) || die "--smtp-url-file: cannot read stdin"
  else
    [ -r "$smtp_url_file" ] || die "--smtp-url-file: cannot read $smtp_url_file"
    smtp_url=$(cat -- "$smtp_url_file") || die "--smtp-url-file: cannot read $smtp_url_file"
  fi
  smtp_url=${smtp_url%$'\r'}
  [[ $smtp_url != *$'\n'* && $smtp_url != *$'\r'* ]] || die "the value of --smtp-url-file contains a newline"
fi

if [ -n "$zitadel_smtp_password_file" ]; then
  # Read the same way as --smtp-url-file above, and never echoed.
  if [ "$zitadel_smtp_password_file" = - ]; then
    [ "$smtp_url_file" != - ] ||
      die "only one of --smtp-url-file and --zitadel-smtp-password-file can read stdin (-); give the other a file"
    [ ! -t 0 ] || die "--zitadel-smtp-password-file - reads a pipe, not a terminal (typing would echo the password)"
    zitadel_smtp_password=$(cat) || die "--zitadel-smtp-password-file: cannot read stdin"
  else
    [ -r "$zitadel_smtp_password_file" ] ||
      die "--zitadel-smtp-password-file: cannot read $zitadel_smtp_password_file"
    zitadel_smtp_password=$(cat -- "$zitadel_smtp_password_file") ||
      die "--zitadel-smtp-password-file: cannot read $zitadel_smtp_password_file"
  fi
  zitadel_smtp_password=${zitadel_smtp_password%$'\r'}
  [[ $zitadel_smtp_password != *$'\n'* && $zitadel_smtp_password != *$'\r'* ]] ||
    die "the value of --zitadel-smtp-password-file contains a newline"
fi
[[ $zitadel_smtp_tls == true || $zitadel_smtp_tls == false ]] || die "--zitadel-smtp-tls must be true or false"
[ -z "$zitadel_smtp_host" ] || [[ $zitadel_smtp_host =~ ^[][A-Za-z0-9.:-]+:[0-9]+$ ]] ||
  die "--zitadel-smtp-host must be host:port, e.g. smtp.example.com:587"

command -v openssl >/dev/null || die "openssl is required"
[[ $https_port =~ ^[0-9]+$ ]] || die "--https-port must be a number"
# Written unquoted, so limited to the characters a host name or an address needs (brackets for [::1]).
for pair in "--entry-host:$entry_host" "--auth-host:$auth_host" "--app-host:$app_host" \
  "--api-host:$api_host" "--portal-host:$portal_host" "--mail-host:$mail_host" "--bind-addr:$bind_addr"; do
  [[ ${pair#*:} =~ ^[][A-Za-z0-9.:-]+$ ]] || die "${pair%%:*} must be a host name or an IP address"
done

# GNU date first, then BSD date.
days_from_now() {
  date -u -d "+$1 days" +%Y-%m-%dT00:00:00Z 2>/dev/null || date -u -v+"$1"d +%Y-%m-%dT00:00:00Z
}
rfc3339() { [[ $1 =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$ ]]; }
[ -n "$pat_expiration" ] || pat_expiration=$(days_from_now 30)
rfc3339 "$pat_expiration" || die "--pat-expiration must be RFC 3339 UTC, e.g. 2027-01-01T00:00:00Z"
[ -n "$login_pat_expiration" ] || login_pat_expiration=$(days_from_now 365)
rfc3339 "$login_pat_expiration" ||
  die "--login-pat-expiration must be RFC 3339 UTC, e.g. 2028-01-01T00:00:00Z"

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
      # A quoted empty value ('' or "") is empty for compose too, so it counts as unset and gets filled.
      value=${BASH_REMATCH[2]}
      [[ $value != "''" && $value != '""' ]] || value=
      have[${BASH_REMATCH[1]}]=$value
    fi
  done <"$out"
fi

unquote() {
  local v=$1
  if [[ $v =~ ^\'(.*)\'$ || $v =~ ^\"(.*)\"$ ]]; then v=${BASH_REMATCH[1]}; fi
  printf '%s' "$v"
}

# Every host the .env will hold (an existing value wins, as below) must be bos.techrida.com or under it, unless
# --allow-any-host: HSTS includeSubDomains on another apex would pin all of its names to HTTPS for a year.
# Checked before anything is created.
if [ -z "$allow_any_host" ]; then
  for pair in "ENTRY_HOST:$entry_host" "AUTH_HOST:$auth_host" "APP_HOST:$app_host" "API_HOST:$api_host" \
    "PORTAL_HOST:$portal_host" "MAIL_HOST:$mail_host"; do
    key=${pair%%:*}
    host=$(unquote "${have[$key]:-}")
    [ -n "$host" ] || host=${pair#*:}
    host=${host,,}
    if [ "$host" != bos.techrida.com ] && [[ $host != *.bos.techrida.com ]]; then
      die "$key must be bos.techrida.com or end in .bos.techrida.com (the Caddyfile's HSTS includes subdomains);" \
        "pass --allow-any-host to use another host"
    fi
  done
fi

# This script reads and rewrites only plain KEY=value lines, while bos-dc.sh also reads `export KEY=...`, spaces
# around `=` and a trailing ` # comment`. For the two edge-mode keys, any other spelling would be invisible here: a
# second line would be appended and bos-dc.sh would take the last one, switching the mode silently. Refuse it.
for key in BOS_EDGE_MODE CADDY_ACME_EMAIL; do
  for line in ${existing[@]+"${existing[@]}"}; do
    if [[ $line =~ ^[[:space:]]*(export[[:space:]]+)?$key[[:space:]]*= ]] &&
      [[ ! $line =~ ^$key=[^[:space:]\#]*$ ]]; then
      die "$key in $out must be written as one plain $key=<value> line (no export, spaces or comment)," \
        "which is how bos-dc.sh and this script both read it; edit $out and run again"
    fi
  done
done

# The edge mode (BOS_EDGE_MODE, read by scripts/bos-dc.sh). An existing value wins, as for every key, but a different
# --mode is refused: silently keeping the old mode would hide the mistake. Checked before anything is created.
case $edge_mode in
  '' | edge | proxy | standalone) ;;
  *) die "--mode must be edge, proxy or standalone" ;;
esac
existing_mode=$(unquote "${have[BOS_EDGE_MODE]:-}")
case $existing_mode in
  '' | edge | proxy | standalone) ;;
  *) die "BOS_EDGE_MODE in $out must be edge, proxy or standalone" ;;
esac
if [ -n "$existing_mode" ] && [ -n "$edge_mode" ] && [ "$edge_mode" != "$existing_mode" ]; then
  die "--mode $edge_mode differs from BOS_EDGE_MODE=$existing_mode in $out; edit $out to change the mode"
fi
# The mode this .env ends up with: the existing value, else the flag, else edge (bos-dc.sh reads an absent key as edge).
mode=${existing_mode:-${edge_mode:-edge}}
# Caddy reads `tls a b` as a certificate and a key file, so the email must be one token; it is written unquoted.
[ -z "$acme_email" ] || [[ $acme_email =~ ^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+$ ]] ||
  die "--acme-email must be one email address (letters, digits and ._%+- before the @), with no spaces or quotes"
existing_email=$(unquote "${have[CADDY_ACME_EMAIL]:-}")
if [ -n "$existing_email" ] && [ -n "$acme_email" ] && [ "$acme_email" != "$existing_email" ]; then
  die "--acme-email differs from CADDY_ACME_EMAIL in $out; edit $out to change it"
fi
if [ "$mode" = standalone ]; then
  email=$existing_email
  email=${email:-$acme_email}
  [ -n "$email" ] ||
    die "standalone mode needs CADDY_ACME_EMAIL, the ACME account email for the public certificates: pass --acme-email"
  [[ $email =~ ^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+$ ]] ||
    die "CADDY_ACME_EMAIL in $out must be one email address, with no spaces or quotes"
fi

# ZITADEL reads its mail provider only when the first start creates the instance: a first start without one leaves
# invites and password resets unsent for good (until the operator adds a provider in the console). An existing
# value in the .env counts. Checked before anything is created.
if [ -z "$no_zitadel_smtp" ]; then
  for pair in "ZITADEL_SMTP_HOST:--zitadel-smtp-host:$zitadel_smtp_host" \
    "ZITADEL_SMTP_FROM:--zitadel-smtp-from:$zitadel_smtp_from"; do
    key=${pair%%:*}
    rest=${pair#*:}
    if [ -z "$(unquote "${have[$key]:-}")" ] && [ -z "${rest#*:}" ]; then
      die "$key is not set: ZITADEL would start with no mail provider, and that is fixed when the first start" \
        "creates the instance, so invites and password resets would never be sent. Pass ${rest%%:*} (and the" \
        "other --zitadel-smtp-* flags), or --no-zitadel-smtp to go on without ZITADEL mail (for example on an" \
        "existing instance whose provider is set in the ZITADEL console)"
    fi
  done
elif [ -z "$(unquote "${have[ZITADEL_SMTP_HOST]:-}")$zitadel_smtp_host" ]; then
  # No provider at all: a sender name or TLS flag alone would be a partial mail setting, which the first-instance
  # setup refuses.
  zitadel_smtp_from_name=
  zitadel_smtp_tls=
fi

# No SMTP flag, no SMTP_URL in the .env, and a person at a terminal: ask for it, without echoing what is typed.
if [ -z "$smtp_url_file" ] && [ -z "$(unquote "${have[SMTP_URL]:-}")" ] && [ -t 0 ]; then
  read -rs -p 'make-prod-env: SMTP_URL (smtps://user:pass@host:465; empty to set it later): ' smtp_url || smtp_url=
  echo >&2
  [[ $smtp_url != *$'\r'* ]] || die "the SMTP_URL typed contains a carriage return"
fi

# The runtime directory: an existing .env decides, so a re-run from another directory never makes a second one.
# An unquoted or double-quoted password with a `$` is interpolated by compose: it would silently change.
for key in SMTP_URL ZITADEL_SMTP_PASSWORD; do
  smtp_existing=${have[$key]:-}
  if [ -n "$smtp_existing" ] && [[ ! $smtp_existing =~ ^\'.*\'$ ]] && [[ $smtp_existing == *'$'* ]]; then
    die "$key in $out holds a \$ outside single quotes, which compose would interpolate;" \
      "wrap the value in single quotes ($key='...') and run again"
  fi
done

# A user without a password, or the reverse, is a mail login that can never succeed, and like the provider it is
# fixed once the first start creates the instance. An existing value wins over a flag, as when the file is written.
smtp_user=$(unquote "${have[ZITADEL_SMTP_USER]:-}")
smtp_user=${smtp_user:-$zitadel_smtp_user}
smtp_password=$(unquote "${have[ZITADEL_SMTP_PASSWORD]:-}")
smtp_password=${smtp_password:-$zitadel_smtp_password}
if { [ -n "$smtp_user" ] && [ -z "$smtp_password" ]; } || { [ -z "$smtp_user" ] && [ -n "$smtp_password" ]; }; then
  die "ZITADEL_SMTP_USER and ZITADEL_SMTP_PASSWORD must be given both or neither (a value already in $out counts):" \
    "pass --zitadel-smtp-user together with --zitadel-smtp-password-file, or neither for a server without login"
fi
unset smtp_user smtp_password

existing_runtime=$(unquote "${have[BOS_RUNTIME_DIR]:-}")
if [ -n "$existing_runtime" ]; then
  [[ $existing_runtime == /* ]] || die "BOS_RUNTIME_DIR in $out must be an absolute path"
  if [ -n "$runtime_dir" ] && [ "$(cd "$runtime_dir" 2>/dev/null && pwd -P)" != "$existing_runtime" ]; then
    die "--runtime-dir differs from BOS_RUNTIME_DIR in $out; edit $out (and move the directory) to change it"
  fi
  runtime_dir=$existing_runtime
elif [ -z "$runtime_dir" ]; then
  runtime_dir="${XDG_STATE_HOME:-${HOME:?set HOME or pass --runtime-dir}/.local/state}/bos/runtime"
fi
# The physical path, even before the directory exists: one component at a time, following each existing directory
# (and its symlinks) with `pwd -P`, so a `..` after a part that does not exist yet resolves the way mkdir -p will.
physical_path() {
  local path=$1 resolved=/ part
  local -a parts
  [[ $path == /* ]] || path="$PWD/$path"
  IFS=/ read -ra parts <<<"$path"
  for part in "${parts[@]}"; do
    case $part in
      '' | .) ;;
      ..) resolved=$(dirname "$resolved") ;;
      *)
        resolved="${resolved%/}/$part"
        [ ! -d "$resolved" ] || resolved=$(cd "$resolved" && pwd -P)
        ;;
    esac
  done
  printf '%s' "$resolved"
}
refuse_in_checkout() {
  [ "$1" = "$home_dir" ] || [[ $1 == "$home_dir"/* ]] || return 0
  if [ "$home_kind" = 'release bundle' ]; then
    die "BOS_RUNTIME_DIR $1 is inside the release bundle $home_dir, which the next release replaces, and its" \
      "secrets with it; move BOS_RUNTIME_DIR outside the bundle (or pass --runtime-dir with a directory outside it)"
  fi
  die "BOS_RUNTIME_DIR $1 is inside the repository checkout $home_dir, where a Docker build (COPY . .)" \
    "or git add could pick up its secrets; move BOS_RUNTIME_DIR outside the checkout (or pass --runtime-dir" \
    "with a directory outside it)"
}
refuse_in_checkout "$(physical_path "$runtime_dir")"
mkdir -p "$runtime_dir"
chmod 700 "$runtime_dir"
runtime_dir=$(cd "$runtime_dir" && pwd -P)

# Keys in the order a fresh file lists them. A value is generated only when the key is missing or empty.
declare -A want=()
order=()
set_key() {
  order+=("$1")
  want[$1]=$2
}
# A single-quoted dotenv value is literal for compose: no `$` interpolation, no escapes. Empty stays empty.
# Single quotes are refused here, in the main shell (a `die` inside `$(...)` would only end the subshell), and so is
# a trailing backslash, which compose reads as escaping the closing quote.
for pair in "--trusted-proxies:$trusted_proxies" "--runtime-dir:$runtime_dir" "$smtp_flag:$smtp_url" \
  "--mail-from:$mail_from" "--admin-username:$admin_username" "--zitadel-smtp-host:$zitadel_smtp_host" \
  "--zitadel-smtp-from:$zitadel_smtp_from" "--zitadel-smtp-from-name:$zitadel_smtp_from_name" \
  "--zitadel-smtp-user:$zitadel_smtp_user" "--zitadel-smtp-password-file:$zitadel_smtp_password"; do
  [[ ${pair#*:} != *"'"* ]] || die "${pair%%:*} must not contain a single quote"
  [[ ${pair#*:} != *'\' ]] || die "${pair%%:*} must not end in a backslash"
done
literal() { [ -z "$1" ] || printf "'%s'" "$1"; }

set_key ENTRY_HOST "$entry_host"
set_key AUTH_HOST "$auth_host"
set_key APP_HOST "$app_host"
set_key API_HOST "$api_host"
set_key PORTAL_HOST "$portal_host"
set_key MAIL_HOST "$mail_host"
set_key CADDY_TLS internal
set_key BIND_ADDR "$bind_addr"
set_key CADDY_HTTPS_PORT "$https_port"
set_key CADDY_TRUSTED_PROXIES "$(literal "$trusted_proxies")"
set_key BOS_RUNTIME_DIR "$(literal "$runtime_dir")"
set_key BOS_CA_CERT_PATH "$(literal "$runtime_dir/caddy-root.crt")"
set_key BOS_ZITADEL_ENV_DIR "$(literal "$runtime_dir")"
set_key SMTP_URL "$(literal "$smtp_url")"
set_key MAIL_FROM "$(literal "$mail_from")"
set_key ZITADEL_ADMIN_USERNAME "$(literal "$admin_username")"
set_key ZITADEL_PAT_EXPIRATION "$pat_expiration"
set_key ZITADEL_LOGIN_CLIENT_PAT_EXPIRATION "$login_pat_expiration"
set_key SESSION_ENC_KEY_ID k1
set_key PORTAL_SESSION_ENC_KEY_ID p1
set_key ZITADEL_SMTP_HOST "$(literal "$zitadel_smtp_host")"
set_key ZITADEL_SMTP_FROM "$(literal "$zitadel_smtp_from")"
set_key ZITADEL_SMTP_FROM_NAME "$(literal "$zitadel_smtp_from_name")"
set_key ZITADEL_SMTP_TLS "$zitadel_smtp_tls"
# Written like the keys above, but registered apart: tools/release marks every `set_key` key required in the
# bundle's env.example, and a server without authentication needs neither of these.
optional_key() { set_key "$@"; }
optional_key ZITADEL_SMTP_USER "$(literal "$zitadel_smtp_user")"
optional_key ZITADEL_SMTP_PASSWORD "$(literal "$zitadel_smtp_password")"
# Read by scripts/bos-dc.sh and compose.standalone.yaml. Written only with a value: a fresh .env records the mode it
# was made for (an empty line is filled), but a re-run without --mode leaves an existing .env without BOS_EDGE_MODE
# as it is (absent means edge).
if [ ${#existing[@]} -eq 0 ] || [ -n "$edge_mode" ] || [ -n "${have[BOS_EDGE_MODE]+set}" ]; then
  optional_key BOS_EDGE_MODE "$mode"
fi
if [ -n "$acme_email" ] || [ -n "$(unquote "${have[CADDY_ACME_EMAIL]:-}")" ]; then
  optional_key CADDY_ACME_EMAIL "$acme_email"
fi

# Secrets: a generator per key, run only when the key needs a value. Hex wherever the value sits in a URL.
# ZITADEL_MASTERKEY must be exactly 32 characters (hex 16).
secret_keys=(
  POSTGRES_PASSWORD BOS_DB_OWNER_PASSWORD BOS_DB_APP_PASSWORD BOS_DB_SYSTEM_PASSWORD ZITADEL_DB_PASSWORD
  PGBACKREST_REPO1_CIPHER_PASS RESTIC_PASSWORD VALKEY_PASSWORD VALKEY_API_PASSWORD VALKEY_WORKER_PASSWORD
  VALKEY_WORKSPACE_PASSWORD VALKEY_PORTAL_PASSWORD ZITADEL_MASTERKEY
  ZITADEL_ADMIN_PASSWORD ZITADEL_LOGIN_COOKIE_SECRET DOCS_LINK_SECRET FIELD_ENC_KEYS
  SESSION_ENC_KEY PORTAL_SESSION_ENC_KEY
)
generate() {
  case $1 in
    POSTGRES_PASSWORD | BOS_DB_OWNER_PASSWORD | BOS_DB_APP_PASSWORD | BOS_DB_SYSTEM_PASSWORD | ZITADEL_DB_PASSWORD | ZITADEL_MASTERKEY)
      hex 16 ;;
    PGBACKREST_REPO1_CIPHER_PASS | RESTIC_PASSWORD | VALKEY_PASSWORD | VALKEY_API_PASSWORD | VALKEY_WORKER_PASSWORD | \
      VALKEY_WORKSPACE_PASSWORD | VALKEY_PORTAL_PASSWORD | ZITADEL_LOGIN_COOKIE_SECRET | DOCS_LINK_SECRET)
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
# The new file is on disk before it replaces the old one, and the rename is on disk before the run reports success:
# a power cut leaves the old .env or the whole new one, never an empty file. `sync FILE` needs GNU coreutils 8.24 or
# later (it fsyncs a directory too); any other sync falls back to flushing everything.
sync -- "$tmp" 2>/dev/null || sync
mv -f "$tmp" "$out"
sync -- "$dir" 2>/dev/null || sync
trap - EXIT
chmod 600 "$out"

if [ ${#added[@]} -eq 0 ]; then
  echo "make-prod-env: $out already complete, nothing added"
else
  echo "make-prod-env: $out: set ${added[*]}"
fi
echo "make-prod-env: BOS_RUNTIME_DIR is $runtime_dir (it holds secrets: the bootstrap's env files)"
# The date counts from when this .env was made, not from the first start: a .env made days early shortens the window.
pat_expires=$(unquote "${final[ZITADEL_PAT_EXPIRATION]}")
echo "make-prod-env: NOTE: the bootstrap's admin.pat expires at $pat_expires (ZITADEL_PAT_EXPIRATION)." \
  "Make the .env on install day: bootstrap and finalize must finish before $pat_expires."
under_home() {
  local home
  [[ $1 != /home/* ]] || return 0
  home=$(cd "${HOME:-/nonexistent}" 2>/dev/null && pwd -P) || return 1
  [ "$1" = "$home" ] || [[ $1 == "$home"/* ]]
}
if under_home "$runtime_dir"; then
  echo "make-prod-env: WARNING: BOS_RUNTIME_DIR $runtime_dir is under a home directory. In production keep these" \
    "secrets in a root-owned 0700 directory: run as root with --runtime-dir /var/lib/bos/runtime (on an existing" \
    ".env, move the directory and edit BOS_RUNTIME_DIR)" >&2
fi
[ -n "${final[SMTP_URL]}" ] ||
  echo "make-prod-env: SMTP_URL is empty; compose.prod.yaml refuses to start until it is set (--smtp-url-file)" >&2
if [ -z "$(unquote "${final[ZITADEL_SMTP_HOST]}")" ] || [ -z "$(unquote "${final[ZITADEL_SMTP_FROM]}")" ]; then
  echo "make-prod-env: WARNING: no ZITADEL mail provider (--no-zitadel-smtp). ZITADEL will never send invites or" \
    "password resets until a provider is added in its console (Instance settings, Email Providers)." >&2
fi
# Standalone ignores CADDY_TRUSTED_PROXIES (compose.standalone.yaml reads STANDALONE_TRUSTED_PROXIES instead).
[ "$mode" = standalone ] || case $(unquote "${final[CADDY_TRUSTED_PROXIES]}") in
  '127.0.0.1/8 ::1/128' | 127.0.0.1/8 | 127.0.0.1/32)
    echo "make-prod-env: CADDY_TRUSTED_PROXIES in $out trusts loopback only, but the host edge reaches Caddy from" \
      "the edge network gateway; set it to $trusted_proxies (see compose.prod.yaml)" >&2
    ;;
esac
# Not a generated secret: the operator pastes Postal's public key, if Postal sends the mail.
[ -n "$(unquote "${have[POSTAL_WEBHOOK_PUBLIC_KEY]:-}")" ] ||
  echo "make-prod-env: bounces from Postal need POSTAL_WEBHOOK_PUBLIC_KEY in $out: paste Postal's public key" \
    "(the p= value of its default DKIM record, or a PEM, single-quoted); until then the bounce webhook answers 401" >&2
if [ "$mode" = standalone ]; then
  # No internal CA in standalone mode: Caddy gets public certificates, so there is nothing to export.
  echo "make-prod-env: standalone: before the first start, point DNS A records (IPv4 only, no AAAA) for" \
    "$(unquote "${final[ENTRY_HOST]}") $(unquote "${final[AUTH_HOST]}") $(unquote "${final[APP_HOST]}")" \
    "$(unquote "${final[API_HOST]}") $(unquote "${final[PORTAL_HOST]}") $(unquote "${final[MAIL_HOST]}")" \
    "at this VPS and open TCP ports 80 and 443: Caddy asks a public certificate for each host" >&2
elif [ ! -f "$runtime_dir/caddy-root.crt" ]; then
  echo "make-prod-env: once core is up, export the edge CA before starting the app profile:" \
    "bash $export_ca --out $runtime_dir/caddy-root.crt" >&2
fi
