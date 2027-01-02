-- 0001_events.sql: Isolated Business OS diagnostics schema inside the dedicated `bos_diag` database.
-- Single-host crestiaOS topology: UNLOGGED daily-partitioned tables (zero extra container RAM, zero WAL/pgBackRest bloat;
-- survives clean restarts, truncates only on unclean crash). Never apply to the business `bos` database.

CREATE SCHEMA IF NOT EXISTS diag;
REVOKE ALL ON SCHEMA diag FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA diag REVOKE ALL ON TABLES FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA diag REVOKE ALL ON SEQUENCES FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA diag REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

CREATE TABLE IF NOT EXISTS diag.schema_version (
  version integer PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);

-- Main scoped event table (7-day UTC rolling retention via daily partition DROP).
CREATE UNLOGGED TABLE IF NOT EXISTS diag.event (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  received_day date NOT NULL DEFAULT (now() AT TIME ZONE 'UTC')::date,
  received_at timestamptz NOT NULL DEFAULT now(),
  occurred_at timestamptz NOT NULL,
  tenant_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  org_kind text NOT NULL CHECK (org_kind IN ('staff', 'customer', 'vendor')),
  party_id uuid,
  surface text NOT NULL CHECK (surface IN ('workspace', 'portal', 'api', 'worker', 'edge')),
  env text NOT NULL,
  service text NOT NULL,
  build text NOT NULL,
  session_alias uuid,
  tab_id uuid,
  doc_id uuid,
  seq bigint,
  source_event_id uuid,
  action_id uuid,
  parent_id uuid,
  request_id text,
  trace_id text,
  span_id text,
  route text NOT NULL,
  kind text NOT NULL,
  stage text NOT NULL,
  result text NOT NULL DEFAULT 'info' CHECK (result IN ('success', 'failure', 'unknown', 'info')),
  source text,
  duration_ms double precision,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  trusted boolean NOT NULL DEFAULT false,
  content_hash text,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (received_day, id)
) PARTITION BY RANGE (received_day);

-- Browser replay dedupe within a UTC receipt day. The transaction-scoped document lock
-- also checks yesterday for midnight retries; differing content is rejected atomically.
CREATE UNIQUE INDEX IF NOT EXISTS diag_event_browser_dedupe_uidx
  ON diag.event (received_day, tenant_id, organization_id, actor_id, session_alias, doc_id, seq)
  WHERE source_event_id IS NULL AND session_alias IS NOT NULL AND doc_id IS NOT NULL AND seq IS NOT NULL;

-- Trusted service fact dedupe within a UTC receipt day.
CREATE UNIQUE INDEX IF NOT EXISTS diag_event_service_dedupe_uidx
  ON diag.event (received_day, tenant_id, service, source_event_id)
  WHERE source_event_id IS NOT NULL;

-- Leading query indexes (no unbounded JSON GIN index).
CREATE INDEX IF NOT EXISTS diag_event_tenant_org_time_idx
  ON diag.event (tenant_id, organization_id, received_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS diag_event_session_time_idx
  ON diag.event (tenant_id, session_alias, received_at ASC)
  WHERE session_alias IS NOT NULL;
CREATE INDEX IF NOT EXISTS diag_event_request_idx
  ON diag.event (tenant_id, request_id)
  WHERE request_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS diag_event_action_idx
  ON diag.event (tenant_id, action_id)
  WHERE action_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS diag_event_failures_idx
  ON diag.event (tenant_id, organization_id, received_at DESC)
  WHERE result = 'failure';

-- Forced RLS: missing transaction-local scope always yields zero rows.
ALTER TABLE diag.event ENABLE ROW LEVEL SECURITY;
ALTER TABLE diag.event FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS diag_event_tenant_select ON diag.event;
CREATE POLICY diag_event_tenant_select ON diag.event
  FOR SELECT
  USING (
    tenant_id = NULLIF(current_setting('diag.tenant_id', true), '')::uuid
    AND organization_id = NULLIF(current_setting('diag.organization_id', true), '')::uuid
    AND received_at <= now()
    AND expires_at > now()
    AND (
      surface <> 'portal'
      OR current_setting('diag.allow_portal', true) = 'true'
    )
    AND (
      NULLIF(current_setting('diag.party_id', true), '') IS NULL
      OR party_id = NULLIF(current_setting('diag.party_id', true), '')::uuid
    )
  );

DROP POLICY IF EXISTS diag_event_insert_scoped ON diag.event;
CREATE POLICY diag_event_insert_scoped ON diag.event
  FOR INSERT
  WITH CHECK (
    tenant_id = NULLIF(current_setting('diag.tenant_id', true), '')::uuid
    AND organization_id = NULLIF(current_setting('diag.organization_id', true), '')::uuid
  );

-- Optional business field / synthetic value payload table (24h retention via hourly DROP).
-- Approved business values only; scalar metadata never lives here and values never live in event.detail.
CREATE UNLOGGED TABLE IF NOT EXISTS diag.synthetic_values (
  event_id uuid NOT NULL,
  received_hour timestamptz NOT NULL,
  tenant_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  values_json jsonb NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (received_hour, event_id)
) PARTITION BY RANGE (received_hour);

CREATE INDEX IF NOT EXISTS diag_synthetic_values_event_idx
  ON diag.synthetic_values (tenant_id, organization_id, event_id);

ALTER TABLE diag.synthetic_values ENABLE ROW LEVEL SECURITY;
ALTER TABLE diag.synthetic_values FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS diag_synth_select ON diag.synthetic_values;
CREATE POLICY diag_synth_select ON diag.synthetic_values
  FOR SELECT
  USING (
    tenant_id = NULLIF(current_setting('diag.tenant_id', true), '')::uuid
    AND organization_id = NULLIF(current_setting('diag.organization_id', true), '')::uuid
    AND current_setting('diag.allow_values', true) = 'true'
    AND expires_at > now()
    AND EXISTS (
      SELECT 1
      FROM diag.event e
      WHERE e.id = diag.synthetic_values.event_id
        AND e.tenant_id = diag.synthetic_values.tenant_id
        AND e.organization_id = diag.synthetic_values.organization_id
        AND e.received_day = (diag.synthetic_values.received_hour AT TIME ZONE 'UTC')::date
        AND e.received_at <= now()
        AND e.expires_at > now()
        AND (
          e.surface <> 'portal'
          OR current_setting('diag.allow_portal', true) = 'true'
        )
        AND (
          NULLIF(current_setting('diag.party_id', true), '') IS NULL
          OR e.party_id = NULLIF(current_setting('diag.party_id', true), '')::uuid
        )
    )
  );

DROP POLICY IF EXISTS diag_synth_insert ON diag.synthetic_values;
CREATE POLICY diag_synth_insert ON diag.synthetic_values
  FOR INSERT
  WITH CHECK (
    tenant_id = NULLIF(current_setting('diag.tenant_id', true), '')::uuid
    AND organization_id = NULLIF(current_setting('diag.organization_id', true), '')::uuid
  );

-- Unscoped operational / pre-auth / framework errors (no tenant reader grant).
CREATE UNLOGGED TABLE IF NOT EXISTS diag.ops (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  received_day date NOT NULL DEFAULT (now() AT TIME ZONE 'UTC')::date,
  received_at timestamptz NOT NULL DEFAULT now(),
  env text NOT NULL,
  service text NOT NULL,
  build text NOT NULL,
  request_id text,
  kind text NOT NULL,
  stage text NOT NULL,
  reason text NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (received_day, id)
) PARTITION BY RANGE (received_day);

ALTER TABLE diag.ops ADD COLUMN IF NOT EXISTS source_event_id uuid;
ALTER TABLE diag.ops ADD COLUMN IF NOT EXISTS content_hash text;

CREATE UNIQUE INDEX IF NOT EXISTS diag_ops_service_dedupe_uidx
  ON diag.ops (received_day, env, service, source_event_id)
  WHERE source_event_id IS NOT NULL;

ALTER TABLE diag.ops ENABLE ROW LEVEL SECURITY;
ALTER TABLE diag.ops FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS diag_ops_insert ON diag.ops;
CREATE POLICY diag_ops_insert ON diag.ops
  FOR INSERT
  WITH CHECK (current_setting('diag.allow_ops_write', true) = 'true');

DROP POLICY IF EXISTS diag_ops_writer_select ON diag.ops;
CREATE POLICY diag_ops_writer_select ON diag.ops
  FOR SELECT
  USING (current_setting('diag.allow_ops_write', true) = 'true');

-- Internal-only diagnostics alert state (isolated from AlertsService / Discord webhooks).
CREATE UNLOGGED TABLE IF NOT EXISTS diag.alert_state (
  alert_key text PRIMARY KEY,
  rule text NOT NULL,
  severity text NOT NULL CHECK (severity IN ('warn', 'critical')),
  surface text NOT NULL,
  release text NOT NULL,
  status text NOT NULL CHECK (status IN ('firing', 'resolved')),
  last_fired_at timestamptz NOT NULL,
  healthy_windows integer NOT NULL DEFAULT 0,
  summary text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Deterministic, catalog-validated partition management procedures (no caller SQL interpolation).
-- All maintenance takes one transaction-scoped advisory lock so creation/retirement is single-owner.
CREATE OR REPLACE FUNCTION diag.ensure_day_partition(target_day date)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, diag
AS $$
DECLARE
  today_utc date := (now() AT TIME ZONE 'UTC')::date;
  suffix text;
  next_day date;
  ev_name text;
  ops_name text;
BEGIN
  IF target_day IS NULL OR target_day < today_utc - 1 OR target_day > today_utc + 2 THEN
    RAISE EXCEPTION 'partition day out of allowed server-time bounds';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('bos:diag:partition_maintenance', 0));
  suffix := to_char(target_day, 'YYYY_MM_DD');
  IF suffix !~ '^\d{4}_\d{2}_\d{2}$' THEN
    RAISE EXCEPTION 'invalid partition day';
  END IF;
  next_day := target_day + 1;
  ev_name := 'event_' || suffix;
  ops_name := 'ops_' || suffix;
  IF to_regclass('diag.' || ev_name) IS NULL THEN
    EXECUTE format(
      'CREATE UNLOGGED TABLE IF NOT EXISTS diag.%I PARTITION OF diag.event FOR VALUES FROM (%L) TO (%L)',
      ev_name, target_day, next_day
    );
  END IF;
  IF to_regclass('diag.' || ops_name) IS NULL THEN
    EXECUTE format(
      'CREATE UNLOGGED TABLE IF NOT EXISTS diag.%I PARTITION OF diag.ops FOR VALUES FROM (%L) TO (%L)',
      ops_name, target_day, next_day
    );
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION diag.ensure_hour_partition(target_hour timestamptz)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, diag
AS $$
DECLARE
  current_hour timestamptz := date_trunc('hour', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
  h timestamptz;
  next_h timestamptz;
  part_name text;
BEGIN
  IF target_hour IS NULL THEN
    RAISE EXCEPTION 'partition hour is required';
  END IF;
  h := date_trunc('hour', target_hour AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
  IF h < current_hour - interval '1 hour' OR h > current_hour + interval '24 hours' THEN
    RAISE EXCEPTION 'partition hour out of allowed server-time bounds';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('bos:diag:partition_maintenance', 0));
  next_h := h + interval '1 hour';
  part_name := 'synthetic_values_' || to_char(h AT TIME ZONE 'UTC', 'YYYY_MM_DD_HH24');
  IF to_regclass('diag.' || part_name) IS NULL THEN
    EXECUTE format(
      'CREATE UNLOGGED TABLE IF NOT EXISTS diag.%I PARTITION OF diag.synthetic_values FOR VALUES FROM (%L) TO (%L)',
      part_name, h, next_h
    );
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION diag.drop_expired_day_partitions(keep_from date)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, diag
AS $$
DECLARE
  rec record;
  dropped integer := 0;
  part_date date;
  suffix text;
  -- Server-derived hard floor: refuse cutoffs that would drop rows still inside 7-day retention.
  safe_keep date := (now() AT TIME ZONE 'UTC')::date - 7;
BEGIN
  IF keep_from IS NULL OR keep_from > safe_keep THEN
    RAISE EXCEPTION 'unsafe partition cutoff: exceeds server-time retention bound';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('bos:diag:partition_maintenance', 0));
  FOR rec IN
    SELECT c.relname
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'diag'
      AND c.relkind IN ('r', 'p')
      AND c.relispartition
      AND (c.relname ~ '^event_\d{4}_\d{2}_\d{2}$' OR c.relname ~ '^ops_\d{4}_\d{2}_\d{2}$')
  LOOP
    suffix := right(rec.relname, 10);
    part_date := make_date(
      substring(suffix, 1, 4)::integer,
      substring(suffix, 6, 2)::integer,
      substring(suffix, 9, 2)::integer
    );
    IF to_char(part_date, 'YYYY_MM_DD') <> suffix THEN
      CONTINUE;
    END IF;
    IF part_date < keep_from THEN
      EXECUTE format('DROP TABLE IF EXISTS diag.%I', rec.relname);
      dropped := dropped + 1;
    END IF;
  END LOOP;
  RETURN dropped;
END;
$$;

CREATE OR REPLACE FUNCTION diag.drop_expired_hour_partitions(keep_from timestamptz)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, diag
AS $$
DECLARE
  rec record;
  dropped integer := 0;
  part_ts timestamptz;
  suffix text;
  -- Server-derived hard floor: refuse cutoffs that would drop rows still inside 24-hour retention.
  safe_keep timestamptz :=
    date_trunc('hour', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' - interval '24 hours';
BEGIN
  IF keep_from IS NULL OR keep_from > safe_keep THEN
    RAISE EXCEPTION 'unsafe partition cutoff: exceeds server-time retention bound';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('bos:diag:partition_maintenance', 0));
  FOR rec IN
    SELECT c.relname
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'diag'
      AND c.relkind IN ('r', 'p')
      AND c.relispartition
      AND c.relname ~ '^synthetic_values_\d{4}_\d{2}_\d{2}_\d{2}$'
  LOOP
    suffix := right(rec.relname, 13);
    part_ts := make_timestamptz(
      substring(suffix, 1, 4)::integer,
      substring(suffix, 6, 2)::integer,
      substring(suffix, 9, 2)::integer,
      substring(suffix, 12, 2)::integer,
      0, 0, 'UTC'
    );
    IF to_char(part_ts AT TIME ZONE 'UTC', 'YYYY_MM_DD_HH24') <> suffix THEN
      CONTINUE;
    END IF;
    IF part_ts < keep_from THEN
      EXECUTE format('DROP TABLE IF EXISTS diag.%I', rec.relname);
      dropped := dropped + 1;
    END IF;
  END LOOP;
  RETURN dropped;
END;
$$;

-- Safe server-derived retirement entry point for the bounded runtime maintenance path.
-- It takes no caller cutoff and can only drop fully expired partitions.
CREATE OR REPLACE FUNCTION diag.retire_expired_partitions()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, diag
AS $$
DECLARE
  dropped_days integer;
  dropped_hours integer;
BEGIN
  dropped_days := diag.drop_expired_day_partitions((now() AT TIME ZONE 'UTC')::date - 7);
  dropped_hours := diag.drop_expired_hour_partitions(
    date_trunc('hour', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' - interval '24 hours'
  );
  RETURN dropped_days + dropped_hours;
END;
$$;

REVOKE ALL ON ALL TABLES IN SCHEMA diag FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA diag FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA diag FROM PUBLIC;

-- Dedicated roles only: strip any inherited business-role grants (e.g. default privileges).
DO $$
DECLARE
  role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['bos_app', 'bos_app_bypass', 'bos_system', 'zitadel'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      EXECUTE format('REVOKE ALL ON SCHEMA diag FROM %I', role_name);
      EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA diag FROM %I', role_name);
      EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA diag FROM %I', role_name);
      EXECUTE format('REVOKE ALL ON ALL FUNCTIONS IN SCHEMA diag FROM %I', role_name);
    END IF;
  END LOOP;
END;
$$;

-- Minimal grants for dedicated, unprivileged, non-owner diagnostics roles only.
-- Producers are insert-only on data (plus SELECT needed for dedupe) and have no UPDATE/DELETE/DDL.
-- The write role can ensure bounded partitions and call the server-derived retirement entry point,
-- but cannot invoke the arbitrary-cutoff drop routines.
DO $$
DECLARE
  role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['bos_diag_writer', 'bos_diag_app'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      EXECUTE format('GRANT USAGE ON SCHEMA diag TO %I', role_name);
      EXECUTE format('GRANT SELECT, INSERT ON diag.event TO %I', role_name);
      EXECUTE format('GRANT SELECT, INSERT ON diag.synthetic_values TO %I', role_name);
      EXECUTE format('GRANT SELECT, INSERT ON diag.ops TO %I', role_name);
      EXECUTE format('GRANT EXECUTE ON FUNCTION diag.ensure_day_partition(date) TO %I', role_name);
      EXECUTE format('GRANT EXECUTE ON FUNCTION diag.ensure_hour_partition(timestamptz) TO %I', role_name);
      EXECUTE format('GRANT EXECUTE ON FUNCTION diag.retire_expired_partitions() TO %I', role_name);
    END IF;
  END LOOP;
  FOREACH role_name IN ARRAY ARRAY['bos_diag_reader'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      EXECUTE format('GRANT USAGE ON SCHEMA diag TO %I', role_name);
      EXECUTE format('GRANT SELECT ON diag.event TO %I', role_name);
      EXECUTE format('GRANT SELECT ON diag.synthetic_values TO %I', role_name);
    END IF;
  END LOOP;
  FOREACH role_name IN ARRAY ARRAY['bos_diag_maintenance'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      EXECUTE format('GRANT USAGE ON SCHEMA diag TO %I', role_name);
      EXECUTE format('GRANT EXECUTE ON FUNCTION diag.ensure_day_partition(date) TO %I', role_name);
      EXECUTE format('GRANT EXECUTE ON FUNCTION diag.ensure_hour_partition(timestamptz) TO %I', role_name);
      EXECUTE format('GRANT EXECUTE ON FUNCTION diag.drop_expired_day_partitions(date) TO %I', role_name);
      EXECUTE format('GRANT EXECUTE ON FUNCTION diag.drop_expired_hour_partitions(timestamptz) TO %I', role_name);
      EXECUTE format('GRANT EXECUTE ON FUNCTION diag.retire_expired_partitions() TO %I', role_name);
    END IF;
  END LOOP;
END;
$$;

INSERT INTO diag.schema_version (version) VALUES (1)
ON CONFLICT (version) DO NOTHING;
