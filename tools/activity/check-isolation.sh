#!/bin/bash
# Run from the repository root after building @bos/db. Only the generated
# Unix socket is shared. No existing database or application network is used.
set -euo pipefail
fixture=$(mktemp -d /tmp/bosdiag.XXXXXXXX)
sock="$fixture/socket"
mkdir -m 733 "$sock"
name="bos-diag-${fixture##*.}"
docker run --rm --detach --network none --name "$name" \
  --tmpfs /tmp:rw,size=256m -v "$sock:/socket" --user postgres \
  --entrypoint sh postgres:16-alpine -ec 'initdb -D /tmp/pg --auth-local=trust --auth-host=reject >/dev/null && exec postgres -D /tmp/pg -c listen_addresses= -k /socket' >/dev/null
trap 'docker stop "$name" >/dev/null || true; rmdir "$sock" "$fixture"' EXIT
for _ in {1..60}; do
  if ! docker inspect "$name" >/dev/null; then exit 1; fi
  if docker exec "$name" pg_isready -U postgres -h /socket >/dev/null; then break; fi
  sleep 1
done
docker exec "$name" createdb -h /socket -U postgres bos_diag
docker exec "$name" psql -h /socket -U postgres -d bos_diag -v ON_ERROR_STOP=1 -c "CREATE ROLE bos_diag_writer LOGIN NOBYPASSRLS; CREATE ROLE bos_diag_reader LOGIN NOBYPASSRLS;"
export DIAG_DATABASE_URL="postgresql://postgres@localhost/bos_diag?host=$sock"
for run in migrate checks migrate checks; do
  node "packages/db/dist/diagnostics/$run.js"
done
docker exec -i "$name" psql -h /socket -U bos_diag_writer -d bos_diag -v ON_ERROR_STOP=1 <<'SQL'
BEGIN;
SET LOCAL diag.tenant_id = '00000000-0000-4000-8000-000000000001';
SET LOCAL diag.organization_id = '00000000-0000-4000-8000-000000000002';
SET LOCAL diag.allow_portal = 'true';
INSERT INTO diag.event(id,occurred_at,tenant_id,organization_id,actor_id,org_kind,surface,env,service,build,route,kind,stage,expires_at)
SELECT gen_random_uuid(),now(),current_setting('diag.tenant_id')::uuid,current_setting('diag.organization_id')::uuid,gen_random_uuid(),'vendor','portal','test','portal','v1','test','page','ready',now()+interval '1 day' RETURNING id AS event_id \gset
INSERT INTO diag.synthetic_values(event_id,received_hour,tenant_id,organization_id,values_json,expires_at)
SELECT :'event_id',date_trunc('hour',now()),tenant_id,organization_id,'{}',now()+interval '1 hour' FROM diag.event;
DO $$ BEGIN
 IF (SELECT count(*) FROM diag.event) <> 1 THEN RAISE EXCEPTION 'missing portal row'; END IF;
 IF EXISTS(SELECT FROM diag.synthetic_values) THEN RAISE EXCEPTION 'values leaked'; END IF;
 SET LOCAL diag.allow_values='true';
 IF (SELECT count(*) FROM diag.synthetic_values) <> 1 THEN RAISE EXCEPTION 'missing allowed values'; END IF;
 SET LOCAL diag.allow_portal='false';
 IF EXISTS(SELECT FROM diag.event) THEN RAISE EXCEPTION 'portal leaked'; END IF;
 IF EXISTS(SELECT FROM diag.synthetic_values) THEN RAISE EXCEPTION 'portal values leaked'; END IF;
 SET LOCAL diag.allow_portal='true';
 SET LOCAL diag.tenant_id='00000000-0000-4000-8000-000000000003';
 IF EXISTS(SELECT FROM diag.event) OR EXISTS(SELECT FROM diag.synthetic_values) THEN RAISE EXCEPTION 'tenant isolation failed'; END IF;
END $$;
COMMIT;
DO $$ BEGIN
 IF EXISTS(SELECT FROM diag.event) THEN RAISE EXCEPTION 'scope survived commit'; END IF;
END $$;
SQL
