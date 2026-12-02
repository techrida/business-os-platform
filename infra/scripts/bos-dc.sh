#!/usr/bin/env bash
# The one compose invocation for an unpacked release bundle. Every production step in RELEASE.md runs through it:
#   export BOS_ENV_FILE=/etc/bos/bos.env
#   scripts/bos-dc.sh --profile core up -d --wait
# With the default BOS_CLAMAV=on and BOS_EDGE_MODE=edge, it runs
#   docker compose --env-file "$BOS_ENV_FILE" -f <bundle>/compose/compose.yaml -f <bundle>/compose/compose.prod.yaml \
#     -f <bundle>/compose/compose.edge.yaml -f <bundle>/compose/compose.release.yaml "$@"
# with absolute -f paths, so it works from any working directory. BOS_EDGE_MODE in the env file picks the third file:
#   edge (the default when the key is absent): compose.edge.yaml, Caddy behind the crestiaOS edge on the external
#     Docker network `edge`, no host port.
#   proxy: no third file. Caddy publishes BIND_ADDR:CADDY_HTTPS_PORT (127.0.0.1:8443) for a front proxy you run on
#     the same host, with its internal CA and CADDY_TRUSTED_PROXIES from the env file.
#   standalone: compose.standalone.yaml. Caddy publishes 0.0.0.0:80 and :443 and gets public ACME certificates for
#     CADDY_ACME_EMAIL, on a VPS with nothing else in front.
# Any other value, an empty one included, is refused. It adds no profile: each step names its own, so a
# command never starts more than that step asks for. BOS_CLAMAV=off in the env file omits the files profile and sets
# DOCUMENTS_SCAN_MODE=off; otherwise it sets clamav. An explicit DOCUMENTS_SCAN_MODE must agree. Explicitly
# targeting clamav (stop or rm) still works: Compose activates the named service's profile.
# BOS_ENV_FILE is required and must be mode 0600 or stricter: production keeps it outside the bundle (the next
# release replaces the bundle), and it holds every secret.
# Docker Compose must be 2.24.4 or later (`docker compose version --short`): compose.prod.yaml uses !override and
# compose.release.yaml uses !reset, and an older Compose fails on them or reads them differently.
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

# Read only the named setting, never execute the secrets file. Last assignment wins; these settings are literals.
# The scan is quote-aware: a line inside a multi-line quoted value of another key (a PEM key, for example) is data,
# not an assignment, so text like "BOS_CLAMAV=off" there is never read as the switch. Inside double quotes a
# backslash escapes the next character (\" does not close the value); single quotes have no escapes. Returns 1 when the
# key is not set, and 3 when the key itself has a multi-line value; `setting` below refuses that, so an unreadable
# switch fails closed instead of falling back to a default.
read_setting() {
  local line value
  line=$(awk -v key="$1" '
    # Whether s holds a quote character q that closes the value (one not escaped by a backslash inside double quotes).
    function closes(s, q,   i, c) {
      if (q == "\047") return index(s, q) > 0
      for (i = 1; i <= length(s); i++) {
        c = substr(s, i, 1)
        if (c == "\\") { i++; continue }
        if (c == q) return 1
      }
      return 0
    }
    {
      sub(/\r$/, "")
      if (open != "") {
        # A continuation line of a multi-line quoted value: data until the closing quote.
        if (closes($0, open)) open = ""
        next
      }
      if (!match($0, /^[[:space:]]*(export[[:space:]]+)?[A-Za-z_][A-Za-z0-9_]*[[:space:]]*=/)) next
      head = substr($0, 1, RLENGTH - 1)
      rest = substr($0, RLENGTH + 1)
      sub(/^[[:space:]]*(export[[:space:]]+)?/, "", head)
      sub(/[[:space:]]+$/, "", head)
      value = rest
      sub(/^[[:space:]]+/, "", value)
      quote = substr(value, 1, 1)
      if ((quote == "\"" || quote == "\047") && !closes(substr(value, 2), quote)) {
        open = quote
        if (head == key) { found = 1; multiline = 1 }
        next
      }
      if (head == key) { found = 1; multiline = 0; last = rest }
    }
    END {
      if (!found) exit 1
      if (multiline) exit 3
      print last
    }' "$BOS_ENV_FILE")
  local status=$?
  ((status == 0)) || return "$status"
  value=$(printf '%s' "$line" | sed -E 's/^[[:space:]]+//;s/[[:space:]]+$//')
  if [[ $value =~ ^\"([^\"]*)\"([[:space:]]+#.*)?$ ]]; then
    value=${BASH_REMATCH[1]}
  elif [[ $value =~ ^\'([^\']*)\'([[:space:]]+#.*)?$ ]]; then
    value=${BASH_REMATCH[1]}
  else
    value=$(printf '%s' "$value" | sed -E 's/[[:space:]]+#.*$//;s/[[:space:]]+$//')
  fi
  printf '%s' "$value"
}

# The named setting's value, or $2 when the env file does not set it. Runs in the main shell (not in $(...)), so a
# refusal stops the script. The value is left in $setting_value, and $setting_found says whether the file sets it.
setting() {
  local status=0
  setting_found=1
  setting_value=$(read_setting "$1") || status=$?
  case $status in
    0) ;;
    1) setting_found=0; setting_value=$2 ;;
    *) die "$1 in the env file has a multi-line value: give it one plain value on one line" ;;
  esac
}

# Where the public traffic comes from; see the header. Read before the Compose version check, like BOS_CLAMAV, so a
# bad value fails before anything runs.
setting BOS_EDGE_MODE edge
case $setting_value in
  edge) edge_file=(-f "$compose_dir/compose.edge.yaml") ;;
  proxy) edge_file=() ;;
  standalone) edge_file=(-f "$compose_dir/compose.standalone.yaml") ;;
  *) die "BOS_EDGE_MODE in the env file must be edge, proxy or standalone (absent means edge)" ;;
esac
# Proxy mode trusts the edge-network gateway (CADDY_TRUSTED_PROXIES). An empty or IPv6 BIND_ADDR publishes on IPv6
# too, and on a host without Docker IPv6 those visitors arrive through Docker's userland proxy from that very gateway,
# so their own X-Forwarded-For would be believed. One IPv4 address only. The shell's value wins in Compose, as here.
if [[ $setting_value == proxy ]]; then
  setting BIND_ADDR 127.0.0.1
  bind_addr=${BIND_ADDR-$setting_value}
  # A literal dotted quad only: Compose expands ${...} in the env file after this check, so a reference could still
  # turn into an IPv6 or empty address.
  octet='(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])'
  [[ $bind_addr =~ ^$octet\.$octet\.$octet\.$octet$ ]] ||
    die "BIND_ADDR must be one literal IPv4 address in proxy mode (default 127.0.0.1): an empty, IPv6 or \${...}" \
      "address could let IPv6 visitors arrive as the trusted edge gateway and set their own X-Forwarded-For"
fi

setting BOS_CLAMAV on
bos_clamav=$setting_value
case $bos_clamav in
  on) scan_mode=clamav ;;
  off) scan_mode=off ;;
  *) die "BOS_CLAMAV in the env file must be on or off" ;;
esac
# An explicit DOCUMENTS_SCAN_MODE, even an empty one, must equal the mode BOS_CLAMAV gives; only an absent one is
# filled in. An empty value would otherwise be replaced here and never reach the services' boot check.
setting DOCUMENTS_SCAN_MODE ""
if ((setting_found)); then
  [[ $setting_value == "$scan_mode" ]] ||
    die "DOCUMENTS_SCAN_MODE in the env file must agree with BOS_CLAMAV (expected $scan_mode)"
fi
# Shell environment takes precedence over --env-file in Compose interpolation: always export the consistent mode.
export DOCUMENTS_SCAN_MODE=$scan_mode

if [[ $bos_clamav == off ]]; then
  args=()
  while (( $# )); do
    case $1 in
      --profile=files) shift ;;
      --profile=\*) die "wildcard profiles are incompatible with BOS_CLAMAV=off: name the profiles you need" ;;
      --profile)
        if [[ ${2:-} == files ]]; then shift 2
        elif [[ ${2:-} == "*" ]]; then
          die "wildcard profiles are incompatible with BOS_CLAMAV=off: name the profiles you need"
        else args+=("$1"); shift
        fi ;;
      *) args+=("$1"); shift ;;
    esac
  done
  set -- ${args[@]+"${args[@]}"}

  # If not inherited, Compose would read COMPOSE_PROFILES from the env file. Override that too, even if empty.
  setting COMPOSE_PROFILES ""
  profiles=${COMPOSE_PROFILES-$setting_value}
  IFS=, read -ra profile_list <<<"$profiles"
  kept=()
  for profile in "${profile_list[@]}"; do
    profile=$(printf '%s' "$profile" | sed -E 's/^[[:space:]]+//;s/[[:space:]]+$//')
    [[ $profile != "*" ]] ||
      die "wildcard profiles are incompatible with BOS_CLAMAV=off: name the profiles you need"
    [[ $profile == files || -z $profile ]] || kept+=("$profile")
  done
  COMPOSE_PROFILES=$(IFS=,; echo "${kept[*]}")
  export COMPOSE_PROFILES
fi

min=2.24.4
version=$(docker compose version --short) || die "\`docker compose version --short\` failed: Docker Compose $min or later is required"
# A prerelease (-rc.1) comes before its release; build metadata (+ds1-0ubuntu1) does not change the version.
[[ $version =~ ^v?([0-9]+)\.([0-9]+)\.([0-9]+)(-[0-9A-Za-z.-]+)?(\+[^[:space:]]*)?$ ]] ||
  die "cannot read the Compose version from \`docker compose version --short\` (\"$version\"): Docker Compose $min or later is required"
IFS=. read -r min_major min_minor min_patch <<<"$min"
found=$((10#${BASH_REMATCH[1]} * 1000000 + 10#${BASH_REMATCH[2]} * 1000 + 10#${BASH_REMATCH[3]}))
[[ -z ${BASH_REMATCH[4]} ]] || found=$((found - 1))
((found >= min_major * 1000000 + min_minor * 1000 + min_patch)) ||
  die "Docker Compose $version is too old: the release overlays use the !override and !reset YAML tags, which need Docker Compose $min or later"

exec docker compose --env-file "$BOS_ENV_FILE" \
  -f "$compose_dir/compose.yaml" \
  -f "$compose_dir/compose.prod.yaml" \
  ${edge_file[@]+"${edge_file[@]}"} \
  -f "$compose_dir/compose.release.yaml" \
  "$@"
