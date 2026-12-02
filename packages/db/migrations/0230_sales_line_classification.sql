ALTER TABLE app.quotation_lines
 ADD COLUMN supply_kind text CHECK (supply_kind IN ('goods','service')),
 ADD COLUMN hs_code text,
 ADD COLUMN hs_description text,
 ADD CONSTRAINT quotation_lines_hs_tuple_check CHECK ((hs_code IS NULL) = (hs_description IS NULL)),
 ADD CONSTRAINT quotation_lines_hs_kind_check CHECK (hs_code IS NULL OR supply_kind IS NOT DISTINCT FROM 'goods'),
 ADD FOREIGN KEY (tenant_id, hs_code) REFERENCES app.hs_codes(tenant_id,code);
--> statement-breakpoint
CREATE INDEX quotation_lines_tenant_hs_code_idx ON app.quotation_lines (tenant_id,hs_code);
--> statement-breakpoint
ALTER TABLE app.sales_order_lines
 ADD COLUMN supply_kind text CHECK (supply_kind IN ('goods','service')),
 ADD COLUMN hs_code text,
 ADD COLUMN hs_description text,
 ADD CONSTRAINT sales_order_lines_hs_tuple_check CHECK ((hs_code IS NULL) = (hs_description IS NULL)),
 ADD CONSTRAINT sales_order_lines_hs_kind_check CHECK (hs_code IS NULL OR supply_kind IS NOT DISTINCT FROM 'goods'),
 ADD FOREIGN KEY (tenant_id, hs_code) REFERENCES app.hs_codes(tenant_id,code);
--> statement-breakpoint
CREATE INDEX sales_order_lines_tenant_hs_code_idx ON app.sales_order_lines (tenant_id,hs_code);
--> statement-breakpoint
ALTER TABLE app.invoice_lines
 ADD COLUMN supply_kind text CHECK (supply_kind IN ('goods','service')),
 ADD COLUMN hs_code text,
 ADD COLUMN hs_description text,
 ADD CONSTRAINT invoice_lines_hs_tuple_check CHECK ((hs_code IS NULL) = (hs_description IS NULL)),
 ADD CONSTRAINT invoice_lines_hs_kind_check CHECK (hs_code IS NULL OR supply_kind IS NOT DISTINCT FROM 'goods'),
 ADD FOREIGN KEY (tenant_id, hs_code) REFERENCES app.hs_codes(tenant_id,code);
--> statement-breakpoint
CREATE INDEX invoice_lines_tenant_hs_code_idx ON app.invoice_lines (tenant_id,hs_code);
