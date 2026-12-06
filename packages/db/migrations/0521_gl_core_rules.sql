-- 0521_gl_core_rules (P7 unit F03): the database rules on the ledger core tables of 0520. J1: a journal balances and
-- has at least 2 lines, checked at commit. J2: journals and journal_lines are append-only. J3: a line is written in
-- its journal's transaction. J4: no journal in a hard-closed period of live books. J5: a line's account is postable,
-- active and effective on the date. Also the guard on gl_accounts. Review ruling R-77 added: a journal's total equals
-- its debit sum (with J1), J4 checks the period against the accounting date, J3 compares transaction ids, a journal's
-- source equals its posting event's, and the account guard and J4 take the tenant's audit chain lock before reading.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE FUNCTION "app"."gl_accounts_guard"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
BEGIN
	IF TG_OP = 'DELETE' THEN
		RAISE EXCEPTION 'gl_accounts: retire the account, never delete it'
			USING ERRCODE = 'check_violation', CONSTRAINT = 'gl_accounts_no_delete';
	END IF;
	-- Lock order: the tenant's audit chain lock (the one audit.append takes, 0008_audit_hardening) before journal_lines
	-- is read. A posting holds that lock from its journal header until COMMIT, so this edit waits for it and then
	-- sees its committed lines. The edit takes the lock moments later anyway, in its own audit row.
	PERFORM pg_advisory_xact_lock(hashtextextended('audit.chain:' || OLD."tenant_id"::text, 0));
	IF (NEW."type" IS DISTINCT FROM OLD."type" OR NEW."code" IS DISTINCT FROM OLD."code"
			OR NEW."is_control" IS DISTINCT FROM OLD."is_control")
		AND EXISTS (
			SELECT 1 FROM "app"."journal_lines"
			 WHERE "tenant_id" = OLD."tenant_id" AND "organization_id" = OLD."organization_id"
			   AND "gl_account_id" = OLD."id") THEN
		RAISE EXCEPTION 'gl_accounts: type, code and is_control are fixed once the account has a journal line'
			USING ERRCODE = 'check_violation', CONSTRAINT = 'gl_accounts_frozen';
	END IF;
	IF NEW."is_postable" AND NOT OLD."is_postable"
		AND EXISTS (
			SELECT 1 FROM "app"."gl_accounts"
			 WHERE "tenant_id" = OLD."tenant_id" AND "organization_id" = OLD."organization_id"
			   AND "parent_id" = OLD."id") THEN
		RAISE EXCEPTION 'gl_accounts: account % has child accounts and cannot be postable', OLD."id"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'gl_accounts_parent_not_postable';
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."gl_accounts_guard"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "gl_accounts_guard" BEFORE UPDATE OR DELETE ON "app"."gl_accounts"
FOR EACH ROW EXECUTE FUNCTION "app"."gl_accounts_guard"();
--> statement-breakpoint
CREATE TRIGGER "journals_append_only" BEFORE UPDATE OR DELETE ON "app"."journals"
FOR EACH ROW EXECUTE FUNCTION "app"."ledger_append_only"();
--> statement-breakpoint
CREATE TRIGGER "journal_lines_append_only" BEFORE UPDATE OR DELETE ON "app"."journal_lines"
FOR EACH ROW EXECUTE FUNCTION "app"."ledger_append_only"();
--> statement-breakpoint
CREATE FUNCTION "app"."journals_period_guard"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
DECLARE
	v_period_id uuid;
	v_status text;
	v_start date;
	v_end date;
	v_state text;
BEGIN
	-- AFTER INSERT, so the foreign key on fiscal_period_id has taken its share lock on the period row before the
	-- audit chain lock below: a closer holding the period FOR UPDATE then finishes first, with no deadlock. The tenant's
	-- audit chain lock (as gl_accounts_guard): a period hard close holds it until COMMIT, so a journal started during
	-- the close reads the closed status.
	PERFORM pg_advisory_xact_lock(hashtextextended('audit.chain:' || NEW."tenant_id"::text, 0));
	-- A supplied period must contain the accounting date; without one, the period that covers the date is used.
	IF NEW."fiscal_period_id" IS NOT NULL THEN
		SELECT "id", "status", "start_date", "end_date" INTO v_period_id, v_status, v_start, v_end
		  FROM "app"."fiscal_periods"
		 WHERE "tenant_id" = NEW."tenant_id" AND "organization_id" = NEW."organization_id"
		   AND "id" = NEW."fiscal_period_id";
		IF NOT FOUND THEN
			RAISE EXCEPTION 'journals: period % not found in this entity', NEW."fiscal_period_id"
				USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'journals_fiscal_period_fk';
		END IF;
		IF NEW."accounting_date" < v_start OR NEW."accounting_date" > v_end THEN
			RAISE EXCEPTION 'journals: period % does not contain the accounting date %', NEW."fiscal_period_id", NEW."accounting_date"
				USING ERRCODE = 'check_violation', CONSTRAINT = 'journals_fiscal_period_date_check';
		END IF;
	ELSE
		SELECT "id", "status" INTO v_period_id, v_status
		  FROM "app"."fiscal_periods"
		 WHERE "tenant_id" = NEW."tenant_id" AND "organization_id" = NEW."organization_id"
		   AND NEW."accounting_date" BETWEEN "start_date" AND "end_date";
		IF NOT FOUND THEN
			RETURN NEW;
		END IF;
	END IF;
	IF NEW."journal_type" = 'closing' OR v_status <> 'hard_closed' THEN
		RETURN NEW;
	END IF;
	SELECT "state" INTO v_state FROM "app"."gl_books"
	 WHERE "tenant_id" = NEW."tenant_id" AND "organization_id" = NEW."organization_id";
	IF NOT FOUND OR v_state <> 'live' THEN
		RETURN NEW;
	END IF;
	RAISE EXCEPTION 'journals: period % is hard-closed', v_period_id
		USING ERRCODE = 'check_violation', CONSTRAINT = 'journals_period_guard_check';
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."journals_period_guard"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "journals_period_guard" AFTER INSERT ON "app"."journals"
FOR EACH ROW EXECUTE FUNCTION "app"."journals_period_guard"();
--> statement-breakpoint
CREATE FUNCTION "app"."journals_source_match"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
DECLARE
	v_source_type text;
	v_source_id uuid;
BEGIN
	SELECT "source_type", "source_id" INTO v_source_type, v_source_id FROM "app"."posting_events"
	 WHERE "tenant_id" = NEW."tenant_id" AND "organization_id" = NEW."organization_id"
	   AND "id" = NEW."posting_event_id";
	IF NOT FOUND THEN
		RAISE EXCEPTION 'journals: posting event % not found in this entity', NEW."posting_event_id"
			USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'journals_posting_event_fk';
	END IF;
	IF NEW."source_type" IS DISTINCT FROM v_source_type OR NEW."source_id" IS DISTINCT FROM v_source_id THEN
		RAISE EXCEPTION 'journals: the source of journal % differs from its posting event %', NEW."id", NEW."posting_event_id"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'journals_source_match_check';
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."journals_source_match"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "journals_source_match" BEFORE INSERT ON "app"."journals"
FOR EACH ROW EXECUTE FUNCTION "app"."journals_source_match"();
--> statement-breakpoint
CREATE FUNCTION "app"."journals_has_lines"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
DECLARE
	v_count integer;
BEGIN
	SELECT count(*) INTO v_count FROM "app"."journal_lines"
	 WHERE "tenant_id" = NEW."tenant_id" AND "organization_id" = NEW."organization_id"
	   AND "journal_id" = NEW."id";
	IF v_count < 2 THEN
		RAISE EXCEPTION 'journals: journal % has % lines, at least 2 are required', NEW."id", v_count
			USING ERRCODE = 'check_violation', CONSTRAINT = 'journals_has_lines_check';
	END IF;
	RETURN NULL;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."journals_has_lines"() FROM PUBLIC;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "journals_has_lines" AFTER INSERT ON "app"."journals"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION "app"."journals_has_lines"();
--> statement-breakpoint
CREATE FUNCTION "app"."journal_lines_balanced"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
DECLARE
	v_count integer;
	v_debit numeric;
	v_credit numeric;
	v_total numeric;
BEGIN
	SELECT count(*), COALESCE(sum("debit_npr"), 0), COALESCE(sum("credit_npr"), 0)
	  INTO v_count, v_debit, v_credit
	  FROM "app"."journal_lines"
	 WHERE "tenant_id" = NEW."tenant_id" AND "organization_id" = NEW."organization_id"
	   AND "journal_id" = NEW."journal_id";
	IF v_count < 2 THEN
		RAISE EXCEPTION 'journal_lines: journal % has % lines, at least 2 are required', NEW."journal_id", v_count
			USING ERRCODE = 'check_violation', CONSTRAINT = 'journal_lines_count_check';
	END IF;
	IF v_debit <> v_credit THEN
		RAISE EXCEPTION 'journal_lines: journal % is not balanced (debit %, credit %)', NEW."journal_id", v_debit, v_credit
			USING ERRCODE = 'check_violation', CONSTRAINT = 'journal_lines_balanced_check';
	END IF;
	SELECT "total_npr" INTO v_total FROM "app"."journals"
	 WHERE "tenant_id" = NEW."tenant_id" AND "organization_id" = NEW."organization_id"
	   AND "id" = NEW."journal_id";
	IF v_total IS DISTINCT FROM v_debit THEN
		RAISE EXCEPTION 'journal_lines: journal % has total % but its debits sum to %', NEW."journal_id", v_total, v_debit
			USING ERRCODE = 'check_violation', CONSTRAINT = 'journal_lines_total_check';
	END IF;
	RETURN NULL;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."journal_lines_balanced"() FROM PUBLIC;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "journal_lines_balanced" AFTER INSERT ON "app"."journal_lines"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION "app"."journal_lines_balanced"();
--> statement-breakpoint
CREATE FUNCTION "app"."journal_lines_same_transaction"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
DECLARE
	v_created_xid xid8;
BEGIN
	SELECT "created_xid" INTO v_created_xid FROM "app"."journals"
	 WHERE "tenant_id" = NEW."tenant_id" AND "organization_id" = NEW."organization_id"
	   AND "id" = NEW."journal_id";
	IF NOT FOUND THEN
		RAISE EXCEPTION 'journal_lines: journal % not found in this entity', NEW."journal_id"
			USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'journal_lines_journal_fk';
	END IF;
	-- pg_current_xact_id() is the top-level transaction, so a line written after a SAVEPOINT still matches.
	IF v_created_xid <> pg_current_xact_id() THEN
		RAISE EXCEPTION 'journal_lines: a line is written in the transaction that creates journal %', NEW."journal_id"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'journal_lines_same_transaction_check';
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."journal_lines_same_transaction"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "journal_lines_same_transaction" BEFORE INSERT ON "app"."journal_lines"
FOR EACH ROW EXECUTE FUNCTION "app"."journal_lines_same_transaction"();
--> statement-breakpoint
CREATE FUNCTION "app"."journal_lines_account_match"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
DECLARE
	v_account "app"."gl_accounts"%ROWTYPE;
	v_journal_type text;
BEGIN
	-- No row lock here: the journal header already holds the tenant's audit chain lock, and gl_accounts_guard takes
	-- it before reading journal_lines, so a type, code or is_control edit waits for this posting (lock order: audit
	-- chain lock, then the account row). Locking the account row here would invert that order and deadlock.
	SELECT * INTO v_account FROM "app"."gl_accounts"
	 WHERE "tenant_id" = NEW."tenant_id" AND "organization_id" = NEW."organization_id"
	   AND "id" = NEW."gl_account_id";
	IF NOT FOUND THEN
		RAISE EXCEPTION 'journal_lines: account % not found in this entity', NEW."gl_account_id"
			USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'journal_lines_gl_account_fk';
	END IF;
	IF NOT v_account."is_postable" THEN
		RAISE EXCEPTION 'journal_lines: account % is not postable', NEW."gl_account_id"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'journal_lines_account_postable_check';
	END IF;
	IF v_account."status" <> 'active' THEN
		RAISE EXCEPTION 'journal_lines: account % is not active', NEW."gl_account_id"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'journal_lines_account_active_check';
	END IF;
	IF NEW."accounting_date" < v_account."effective_from"
		OR (v_account."effective_to" IS NOT NULL AND NEW."accounting_date" >= v_account."effective_to") THEN
		RAISE EXCEPTION 'journal_lines: account % is not effective on %', NEW."gl_account_id", NEW."accounting_date"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'journal_lines_account_effective_check';
	END IF;
	IF v_account."is_control" THEN
		SELECT "journal_type" INTO v_journal_type FROM "app"."journals"
		 WHERE "tenant_id" = NEW."tenant_id" AND "organization_id" = NEW."organization_id"
		   AND "id" = NEW."journal_id";
		IF v_journal_type = 'manual' THEN
			RAISE EXCEPTION 'journal_lines: control account % refuses a manual journal line', NEW."gl_account_id"
				USING ERRCODE = 'check_violation', CONSTRAINT = 'journal_lines_control_account_check';
		END IF;
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."journal_lines_account_match"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "journal_lines_account_match" BEFORE INSERT ON "app"."journal_lines"
FOR EACH ROW EXECUTE FUNCTION "app"."journal_lines_account_match"();
--> statement-breakpoint
REVOKE UPDATE, DELETE ON "app"."journals" FROM "bos_app";
--> statement-breakpoint
REVOKE UPDATE, DELETE ON "app"."journal_lines" FROM "bos_app";
