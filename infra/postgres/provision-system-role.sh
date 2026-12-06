#!/usr/bin/env bash
# Creates or repairs the read-only role bos_system and gives it exactly its grants, on a database that already exists
# (init-dbs.sh runs only on the first start of an EMPTY volume, and cannot grant on tables that do not exist yet).
#
#   bash infra/postgres/provision-system-role.sh     (repository checkout; reads .env, or BOS_ENV_FILE when set)
#   bash postgres/provision-system-role.sh           (unpacked release bundle, with BOS_ENV_FILE exported)
#
# Run it after migrate. Safe to run again: the role keeps its name, gets its password and attributes re-applied, loses
# every privilege it holds and gets back exactly the list below (packages/db/src/system-role.ts,
# SYSTEM_ROLE_SELECT_TABLES and SYSTEM_ROLE_SELECT_COLUMNS; tools/policy/system-role.test.mjs keeps them equal). Exit 0 when the role is correct,
# 1 when any step failed. The password is never printed and never put on a command line.
set -euo pipefail

script_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
# A repository checkout has this script at infra/postgres/. An unpacked release bundle mirrors infra/ at its own root.
if [[ "$(basename "$(dirname "$script_dir")")" == infra ]]; then
  bundle=""
  cd "$script_dir/../.."
else
  bundle=$(dirname "$script_dir")
  cd "$bundle"
fi

log() { echo "provision-system-role: $*" >&2; }

if [[ -n "$bundle" ]]; then
  [[ -n "${BOS_ENV_FILE:-}" ]] || { log "BOS_ENV_FILE is not set. export BOS_ENV_FILE=<production env file> first."; exit 1; }
  env_file=$BOS_ENV_FILE
else
  env_file=${BOS_ENV_FILE:-.env}
fi
[[ -f "$env_file" ]] || { log "$env_file not found in $(pwd)"; exit 1; }

compose() {
  if [[ -n "$bundle" ]]; then
    bash "$bundle/scripts/bos-dc.sh" --profile core "$@"
  else
    docker compose --env-file "$env_file" \
      -f infra/compose/compose.yaml -f infra/compose/compose.dev.yaml \
      --profile core "$@"
  fi
}

system_pw=$(grep '^BOS_DB_SYSTEM_PASSWORD=' "$env_file" | head -n1 | cut -d= -f2- || true)
system_pw=${system_pw#[\"\']}
system_pw=${system_pw%[\"\']}
[[ -n "$system_pw" ]] || { log "BOS_DB_SYSTEM_PASSWORD is not set in the env file"; exit 1; }

compose ps --status running --services | grep -qx postgres || {
  log "the postgres service is not running. Start the core stack first."
  exit 1
}

# One transaction: a failure leaves the role as it was. Schema app missing (migrate never ran) fails here, correctly.
BOS_DB_SYSTEM_PASSWORD=$system_pw compose exec -T -u postgres -e BOS_DB_SYSTEM_PASSWORD postgres \
  psql -v ON_ERROR_STOP=1 -q -d bos <<'SQL'
\getenv system_pw BOS_DB_SYSTEM_PASSWORD
BEGIN;
SELECT format('CREATE ROLE %I LOGIN BYPASSRLS PASSWORD %L', 'bos_system', :'system_pw')
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'bos_system') \gexec
ALTER ROLE bos_system LOGIN BYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD :'system_pw';
REVOKE ALL ON ALL TABLES IN SCHEMA app, audit, ops, public FROM bos_system;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA app, audit, ops, public FROM bos_system;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app, audit, ops FROM bos_system;
REVOKE ALL ON SCHEMA app, audit, ops, public FROM bos_system;
GRANT CONNECT ON DATABASE bos TO bos_system;
GRANT USAGE ON SCHEMA app TO bos_system;
GRANT SELECT ON app.tenants TO bos_system;
GRANT SELECT ON app.organizations TO bos_system;
GRANT SELECT ON app.idp_orgs TO bos_system;
GRANT SELECT ON app.users TO bos_system;
GRANT SELECT ON app.outbox TO bos_system;
GRANT SELECT (id, tenant_id) ON app.document_versions TO bos_system;
DO $$ BEGIN IF to_regclass('app.integration_connections') IS NOT NULL THEN GRANT SELECT (id, tenant_id, organization_id, adapter_key) ON app.integration_connections TO bos_system; END IF; END $$;
-- Memberships are not reset above: a role bos_system belongs to would lend it that role's privileges. Refuse instead.
DO $$
DECLARE v_group text;
BEGIN
  SELECT g.rolname INTO v_group FROM pg_auth_members m
    JOIN pg_roles r ON r.oid = m.member JOIN pg_roles g ON g.oid = m.roleid
   WHERE r.rolname = 'bos_system' LIMIT 1;
  IF v_group IS NOT NULL THEN
    RAISE EXCEPTION 'bos_system is a member of role %: remove the membership (REVOKE % FROM bos_system) and run again', v_group, v_group;
  END IF;
END $$;
COMMIT;
SQL

echo "provision-system-role: role bos_system is ready"
