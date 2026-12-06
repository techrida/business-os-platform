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
-- S02: rfq-invite-email's own department-approved request PR-QA-S02 (opening an RFQ uses a request up, so it shares
-- none with the p4 specs; export-ids.sh exports it as BOS_E2E_S02_RFQ_PR_ID), and a primary contact with an email for
-- the vendor it invites, Dev Vendor Co (VEND-DEV), so the email has someone to go to even before the vendor's portal
-- user first signs in. Fictional data; the contact has a job-hint pun name.
DO $s02$
DECLARE
  v_tenant uuid; v_org uuid; v_dept uuid; v_cc uuid; v_proc uuid; v_vendor uuid; v_pr uuid;
BEGIN
  SELECT o.tenant_id, o.id INTO v_tenant, v_org FROM app.organizations o WHERE o.legal_name = 'Techrida Pvt. Ltd.';
  SELECT id INTO v_dept FROM app.departments WHERE organization_id = v_org AND status = 'active' AND lower(btrim(name)) = 'operations';
  SELECT id INTO v_cc FROM app.cost_centers WHERE organization_id = v_org AND code = 'OPERATIONS';
  SELECT id INTO v_proc FROM app.users WHERE tenant_id = v_tenant AND lower(email) = 'procurement@dev.bos.test';
  SELECT v.id INTO v_vendor FROM app.vendors v WHERE v.tenant_id = v_tenant AND v.status = 'approved'
     AND EXISTS (SELECT 1 FROM app.parties p WHERE p.id = v.id AND p.code = 'VEND-DEV');
  IF v_org IS NULL OR v_dept IS NULL OR v_cc IS NULL OR v_proc IS NULL OR v_vendor IS NULL THEN
    RAISE NOTICE 'S02 fixture skipped: seed rows missing (org %, dept %, cost centre %, procurement user %, vendor %)', v_org, v_dept, v_cc, v_proc, v_vendor;
    RETURN;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM app.purchase_requests WHERE organization_id = v_org AND number = 'PR-QA-S02') THEN
    v_pr := gen_random_uuid();
    INSERT INTO app.purchase_requests (id, tenant_id, organization_id, request_type, department_id, requester_user_id, cost_center_id, justification, required_by, budget_code, currency)
    VALUES (v_pr, v_tenant, v_org, 'goods', v_dept, v_proc, v_cc, 'QA fixture: monitors for the vendor email spec', '2030-12-01', 'QA-S02', 'NPR');
    INSERT INTO app.purchase_request_lines (tenant_id, organization_id, purchase_request_id, line_no, description, uom, quantity, estimated_unit_price, estimated_amount)
    VALUES (v_tenant, v_org, v_pr, 1, 'Monitor', 'pcs', 2, 12000, 24000);
    -- Lines first: an approved request's lines are frozen.
    UPDATE app.purchase_requests SET status = 'dept_approved', fx_rate = 1, estimated_total = 24000, estimated_total_npr = 24000, number = 'PR-QA-S02'
     WHERE id = v_pr;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM app.vendor_contacts c WHERE c.tenant_id = v_tenant AND c.vendor_id = v_vendor AND c.is_primary) THEN
    INSERT INTO app.vendor_contacts (tenant_id, vendor_id, full_name, email_norm, country, title, is_primary)
    VALUES (v_tenant, v_vendor, 'Penny Quote', 'penny.quote@devvendor.test', 'NP', 'Sales', true);
  ELSIF NOT EXISTS (SELECT 1 FROM app.vendor_contacts c WHERE c.tenant_id = v_tenant AND c.vendor_id = v_vendor AND c.is_primary AND c.email_norm IS NOT NULL) THEN
    RAISE NOTICE 'S02 fixture: Dev Vendor Co already has a primary contact without an email; left as it is';
  END IF;
END
$s02$;

-- S03: rfq-files-revisions' own department-approved request PR-QA-S03 (opening an RFQ uses a request up, so it shares
-- none with the p4 or S02 specs; export-ids.sh exports it as BOS_E2E_S03_RFQ_PR_ID). The spec invites Dev Vendor Co.
DO $s03$
DECLARE
  v_tenant uuid; v_org uuid; v_dept uuid; v_cc uuid; v_proc uuid; v_pr uuid;
BEGIN
  SELECT o.tenant_id, o.id INTO v_tenant, v_org FROM app.organizations o WHERE o.legal_name = 'Techrida Pvt. Ltd.';
  SELECT id INTO v_dept FROM app.departments WHERE organization_id = v_org AND status = 'active' AND lower(btrim(name)) = 'operations';
  SELECT id INTO v_cc FROM app.cost_centers WHERE organization_id = v_org AND code = 'OPERATIONS';
  SELECT id INTO v_proc FROM app.users WHERE tenant_id = v_tenant AND lower(email) = 'procurement@dev.bos.test';
  IF v_org IS NULL OR v_dept IS NULL OR v_cc IS NULL OR v_proc IS NULL THEN
    RAISE NOTICE 'S03 fixture skipped: seed rows missing (org %, dept %, cost centre %, procurement user %)', v_org, v_dept, v_cc, v_proc;
    RETURN;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM app.purchase_requests WHERE organization_id = v_org AND number = 'PR-QA-S03') THEN
    v_pr := gen_random_uuid();
    INSERT INTO app.purchase_requests (id, tenant_id, organization_id, request_type, department_id, requester_user_id, cost_center_id, justification, required_by, budget_code, currency)
    VALUES (v_pr, v_tenant, v_org, 'goods', v_dept, v_proc, v_cc, 'QA fixture: chairs for the RFQ files and revisions spec', '2030-12-01', 'QA-S03', 'NPR');
    INSERT INTO app.purchase_request_lines (tenant_id, organization_id, purchase_request_id, line_no, description, uom, quantity, estimated_unit_price, estimated_amount)
    VALUES (v_tenant, v_org, v_pr, 1, 'Office chair', 'pcs', 1, 12500, 12500);
    -- Lines first: an approved request's lines are frozen.
    UPDATE app.purchase_requests SET status = 'dept_approved', fx_rate = 1, estimated_total = 12500, estimated_total_npr = 12500, number = 'PR-QA-S03'
     WHERE id = v_pr;
  END IF;
END
$s03$;

-- commercial

COMMIT;
