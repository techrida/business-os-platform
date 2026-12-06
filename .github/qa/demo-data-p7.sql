-- P7 demo fixtures for the QA browser specs. Applied by .github/actions/qa-fixtures after demo-data.sql, twice in a
-- row: every statement must be safe to run again on the same data (insert only what is missing, never delete).
-- One section per lane, in this order. Add your rows inside your lane's section and set bos.actor_id first.
BEGIN;
SELECT set_config('bos.tenant_id', o.tenant_id::text, true), set_config('bos.organization_id', o.id::text, true),
       set_config('bos.actor_kind', 'system', true), set_config('bos.actor_id', 'p7-qa-fixture-platform', true),
       set_config('bos.correlation_id', 'p7-demo-data', true), set_config('bos.ip', '', true), set_config('bos.user_agent', '', true)
  FROM app.organizations o WHERE o.legal_name = 'Techrida Pvt. Ltd.';

-- platform
-- Sample row that proves this file runs: an inactive cost centre no screen offers in a picker.
INSERT INTO app.cost_centers (tenant_id, organization_id, code, name, active)
  SELECT o.tenant_id, o.id, 'ZZ-QA-P7', 'ZZ QA P7 sample', false FROM app.organizations o
   WHERE o.legal_name = 'Techrida Pvt. Ltd.'
     AND NOT EXISTS (SELECT 1 FROM app.cost_centers c WHERE c.organization_id = o.id AND c.code = 'ZZ-QA-P7');

-- people

-- finance

-- supply
-- S02: vendor emails on for the demo company, so the QA browser spec rfq-invite-email sees the invitation email.
SELECT set_config('bos.actor_id', 'p7-qa-fixture-vendor-emails', true);
INSERT INTO app.settings (tenant_id, organization_id, key, version, value)
  SELECT o.tenant_id, o.id, 'outbound.vendor_emails', 1, 'true'::jsonb
    FROM app.organizations o
   WHERE o.legal_name = 'Techrida Pvt. Ltd.'
     AND NOT EXISTS (SELECT 1 FROM app.settings s WHERE s.organization_id = o.id AND s.key = 'outbound.vendor_emails');

-- commercial

COMMIT;
