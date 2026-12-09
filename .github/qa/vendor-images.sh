#!/usr/bin/env bash
# Pulls the six pinned third-party images of the QA stack, all at once, each retried (caddy is built here: registry.sh,
# qa-cache). Pulling them directly (about 22 s) beat saving them into a cached tar and loading it back (37-46 s per
# shard; round 7, CI-FU-1).
set -euo pipefail
[[ "${1:-}" == pull ]] || { echo "usage: bash .github/qa/vendor-images.sh pull" >&2; exit 2; }
mapfile -t images < <(docker compose -f infra/compose/compose.yaml -f infra/compose/compose.dev.yaml --profile '*' config --no-interpolate --format json |
  jq -er '.services | .["zitadel-api","valkey","clamav","gotenberg","mailpit","seed-zitadel"].image' | sort -u)
[[ ${#images[@]} == 6 ]]
pids=()
for ref in "${images[@]}"; do
  [[ "$ref" == *@sha256:* ]]
  (
    for attempt in 1 2 3; do
      docker pull --quiet "$ref" >/dev/null && exit 0
      echo "::warning::docker pull failed (attempt $attempt): $ref" >&2
      sleep $((attempt * 10))
    done
    exit 1
  ) &
  pids+=("$!")
done
for pid in "${pids[@]}"; do wait "$pid"; done
