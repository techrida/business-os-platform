-- 0001_events.sql: Isolated Business OS diagnostics schema inside the dedicated `bos_diag` database.
-- Single-host crestiaOS topology: UNLOGGED daily-partitioned tables (zero extra container RAM, zero WAL/pgBackRest bloat;
-- survives clean restarts, truncates only on unclean crash). Never apply to the business `bos` database.

CREATE SCHEMA IF NOT EXISTS diag;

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

-- Browser replay dedupe within a UTC receipt day.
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
CREATE UNLOGGED TABLE IF NOT EXISTS diag.synthetic_values (
  event_id uuid NOT NULL,
  received_hour timestamptz NOT NULL,
  tenant_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  values_json jsonb NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (received_hour, event_id)
) PARTITION BY RANGE (received_hour);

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

ALTER TABLE diag.ops ENABLE ROW LEVEL SECURITY;
ALTER TABLE diag.ops FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS diag_ops_insert ON diag.ops;
CREATE POLICY diag_ops_insert ON diag.ops
  FOR INSERT
  WITH CHECK (current_setting('diag.allow_ops_write', true) = 'true');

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
CREATE OR REPLACE FUNCTION diag.ensure_day_partition(target_day date)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, diag
AS $$
DECLARE
  suffix text := to_char(target_day, 'YYYY_MM_DD');
  next_day date := target_day + 1;
  ev_name text := 'event_' || suffix;
  ops_name text := 'ops_' || suffix;
BEGIN
  IF suffix !~ '^\d{4}_\d{2}_\d{2}$' THEN
    RAISE EXCEPTION 'invalid partition day';
  END IF;
  IF to_regclass('diag.' || ev_name) IS NULL THEN
    EXECUTE format(
      'CREATE UNLOGGED TABLE diag.%I PARTITION OF diag.event FOR VALUES FROM (%L) TO (%L)',
      ev_name, target_day, next_day
    );
  END IF;
  IF to_regclass('diag.' || ops_name) IS NULL THEN
    EXECUTE format(
      'CREATE UNLOGGED TABLE diag.%I PARTITION OF diag.ops FOR VALUES FROM (%L) TO (%L)',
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
  h timestamptz := date_trunc('hour', target_hour AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
  next_h timestamptz := h + interval '1 hour';
  part_name text := 'synthetic_values_' || to_char(h AT TIME ZONE 'UTC', 'YYYY_MM_DD_HH24');
BEGIN
  IF to_regclass('diag.' || part_name) IS NULL THEN
    EXECUTE format(
      'CREATE UNLOGGED TABLE diag.%I PARTITION OF diag.synthetic_values FOR VALUES FROM (%L) TO (%L)',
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
BEGIN
  FOR rec IN
    SELECT c.relname
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'diag'
      AND (c.relname ~ '^event_\d{4}_\d{2}_\d{2}$' OR c.relname ~ '^ops_\d{4}_\d{2}_\d{2}$')
  LOOP
    part_date := to_date(right(rec.relname, 10), 'YYYY_MM_DD');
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
BEGIN
  FOR rec IN
    SELECT c.relname
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'diag'
      AND c.relname ~ '^synthetic_values_\d{4}_\d{2}_\d{2}_\d{2}$'
  LOOP
    part_ts := to_timestamp(right(rec.relname, 13), 'YYYY_MM_DD_HH24') AT TIME ZONE 'UTC';
    IF part_ts < keep_from THEN
      EXECUTE format('DROP TABLE IF EXISTS diag.%I', rec.relname);
      dropped := dropped + 1;
    END IF;
  END LOOP;
  RETURN dropped;
END;
$$;

INSERT INTO diag.schema_version (version) VALUES (1)
ON CONFLICT (version) DO NOTHING;
