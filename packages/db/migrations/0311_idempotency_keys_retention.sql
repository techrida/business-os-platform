-- 0311_idempotency_keys_retention (P7 unit X-C21): the nightly maintenance sweep deletes idempotency keys older
-- than 7 days, tenant by tenant. This index lets it find them without reading the whole table.
CREATE INDEX "idempotency_keys_tenant_created_idx" ON "app"."idempotency_keys" USING btree ("tenant_id","created_at");
