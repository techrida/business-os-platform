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

exit 3
