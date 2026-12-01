#!/usr/bin/env bash
# Copies Caddy's local root certificate (the public half of the `tls internal` CA) out of the running caddy
# container of a compose project. Works for dev (project `bos`) and for a prod stack on its own project name.
# Prod: bash infra/scripts/export-ca.sh --out "$BOS_RUNTIME_DIR/caddy-root.crt" (see compose.prod.yaml, step 2).
# Node processes use the file through NODE_EXTRA_CA_CERTS; trust-dev-ca.ps1 imports it into Windows.
# Safe to re-run. If the caddy-data volume is wiped, Caddy creates a NEW root CA: run this again and trust it again.
set -euo pipefail

usage() {
  cat <<'EOF'
Usage: infra/scripts/export-ca.sh [--project <name>] --out <path>

Copies /data/caddy/pki/authorities/local/root.crt from the running caddy container of a
compose project to a local file (mode 0644).

Options:
  --project <name>  compose project name (default: $COMPOSE_PROJECT_NAME, else bos)
  --out <path>      where to write the certificate (required; no default, so it never lands in the
                    repo by accident). Prod: "$BOS_RUNTIME_DIR/caddy-root.crt"; dev: .dev/caddy-root.crt
  -h, --help        show this help
EOF
}

die_usage() {
  echo "export-ca: $1" >&2
  usage >&2
  exit 2
}

project=
out=
src="/data/caddy/pki/authorities/local/root.crt"

while (($# > 0)); do
  case "$1" in
    --project | --out)
      if (($# < 2)) || [[ -z "$2" || "$2" == -* ]]; then
        die_usage "$1 needs a value"
      fi
      if [[ "$1" == --project ]]; then project="$2"; else out="$2"; fi
      shift 2
      ;;
    -h | --help)
      usage
      exit 0
      ;;
    *)
      die_usage "unknown option: $1"
      ;;
  esac
done
[[ -n "$out" ]] || die_usage "--out is required"

if [[ -n "${BOS_ENV_FILE:-}" && -z "$project" ]]; then
  cid="$("$(dirname "${BASH_SOURCE[0]}")/bos-dc.sh" --profile core ps -q caddy)"
else
  [[ -n "$project" ]] || project="${COMPOSE_PROJECT_NAME:-bos}"
  cid="$(docker ps -q \
    --filter "label=com.docker.compose.project=${project}" \
    --filter "label=com.docker.compose.service=caddy" | head -n 1)"
fi
if [[ -z "$cid" ]]; then
  echo "export-ca: the caddy container of the selected compose project is not running. Start the stack first." >&2
  exit 1
fi

mkdir -p "$(dirname "$out")"
tmp="$(mktemp "$(dirname "$out")/.caddy-root.XXXXXX")"
trap 'rm -f "$tmp"' EXIT

# Caddy writes the root CA when it loads its first "tls internal" site, so allow a short wait.
copied=""
for _ in $(seq 1 30); do
  if docker cp "$cid:$src" "$tmp" 2>/dev/null && [[ -s "$tmp" ]]; then
    copied=1
    break
  fi
  sleep 1
done
if [[ -z "$copied" ]]; then
  echo "export-ca: no root certificate at $src after 30 s. Check: docker logs $cid" >&2
  exit 1
fi

# A CA certificate is public. It must be world-readable: containers that run as non-root users
# (k6, node) mount it read-only and fail TLS with "permission denied" otherwise.
chmod 644 "$tmp"
mv -f "$tmp" "$out"
chmod 644 "$out"

if command -v openssl >/dev/null; then
  openssl x509 -in "$out" -noout -subject -enddate -fingerprint -sha256
fi
echo "export-ca: wrote $out"
