// Exercise the real list handler/service and its generated visibility/search predicates without a server.
// SQLite executes the WHERE clause over the joined parties/customers tables (ILIKE is rewritten to LIKE, which
// SQLite matches case-insensitively); the typo-tolerant step needs pg_trgm, so the match counts stay above the
// exact-search threshold here and the fuzzy path is covered by the Postgres integration test.
import 'reflect-metadata';

import { DatabaseSync } from 'node:sqlite';

import { customers } from '@bos/db';
import { PgDialect } from 'drizzle-orm/pg-core';
import { type SQL } from 'drizzle-orm';
import { expect, it } from 'vitest';

import { AuditService } from '../../platform/audit/audit.service';
import { can, type Principal } from '../../platform/authz/can';
import { CAN_KEY } from '../../platform/authz/decorators';
import type { Db } from '../../platform/db/db.module';
import type { AuthzService } from '../../platform/authz/authz.service';
import type { NumberingService } from '../../platform/settings/numbering.service';
import { CustomersController } from './customers.controller';
import type { CustomersCaller } from './customers.caller';
import { CustomersService } from './customers.service';

interface Row {
  [key: string]: unknown;
}

it('searches names with tenant and owner visibility, and requires customer.read', async () => {
  const sqlite = new DatabaseSync(':memory:');
  try {
    sqlite.exec(`ATTACH DATABASE ':memory:' AS app;
    CREATE TABLE app.parties (
      id TEXT, tenant_id TEXT, code TEXT, legal_name TEXT, website TEXT, pan_vat_no TEXT,
      industry TEXT, kind TEXT, vat_registered INTEGER, address_line TEXT, address_city TEXT,
      country TEXT, default_currency TEXT, created_at TEXT, updated_at TEXT
    );
    CREATE TABLE app.customers (
      id TEXT, tenant_id TEXT, party_kind TEXT, relationship TEXT, owner_user_id TEXT,
      merged_into_id TEXT, logo_document_id TEXT, reminders_opt_out INTEGER,
      reminders_opt_out_reason TEXT, version INTEGER, created_at TEXT, updated_at TEXT
    );
    INSERT INTO app.parties VALUES
      ('mine', 'tenant-a', 'PTY-1', 'Mountain Legal Ltd', NULL, NULL, NULL, 'company', 0, NULL, NULL, 'NP', NULL, '2026-01-01', '2026-01-01'),
      ('mine-2', 'tenant-a', 'PTY-4', 'Mountain Two Ltd', NULL, NULL, NULL, 'company', 0, NULL, NULL, 'NP', NULL, '2026-01-01', '2026-01-01'),
      ('mine-3', 'tenant-a', 'PTY-5', 'Mountain Three Ltd', NULL, NULL, NULL, 'company', 0, NULL, NULL, 'NP', NULL, '2026-01-01', '2026-01-01'),
      ('mine-4', 'tenant-a', 'PTY-6', 'Mountain Four Ltd', NULL, NULL, NULL, 'company', 0, NULL, NULL, 'NP', NULL, '2026-01-01', '2026-01-01'),
      ('mine-5', 'tenant-a', 'PTY-7', 'Mountain Five Ltd', NULL, NULL, NULL, 'company', 0, NULL, NULL, 'NP', NULL, '2026-01-01', '2026-01-01'),
      ('other-owner', 'tenant-a', 'PTY-2', 'Mountain Other Ltd', NULL, NULL, NULL, 'company', 0, NULL, NULL, 'NP', NULL, '2026-01-01', '2026-01-01'),
      ('other-tenant', 'tenant-b', 'PTY-3', 'Mountain Secret Ltd', NULL, NULL, NULL, 'company', 0, NULL, NULL, 'NP', NULL, '2026-01-01', '2026-01-01');
    INSERT INTO app.customers VALUES
      ('mine', 'tenant-a', 'customer', 'prospect', 'user-a', NULL, NULL, 0, NULL, 1, '2026-01-01', '2026-01-01'),
      ('mine-2', 'tenant-a', 'customer', 'prospect', 'user-a', NULL, NULL, 0, NULL, 1, '2026-01-01', '2026-01-01'),
      ('mine-3', 'tenant-a', 'customer', 'prospect', 'user-a', NULL, NULL, 0, NULL, 1, '2026-01-01', '2026-01-01'),
      ('mine-4', 'tenant-a', 'customer', 'prospect', 'user-a', NULL, NULL, 0, NULL, 1, '2026-01-01', '2026-01-01'),
      ('mine-5', 'tenant-a', 'customer', 'prospect', 'user-a', NULL, NULL, 0, NULL, 1, '2026-01-01', '2026-01-01'),
      ('other-owner', 'tenant-a', 'customer', 'prospect', 'user-b', NULL, NULL, 0, NULL, 1, '2026-01-01', '2026-01-01'),
      ('other-tenant', 'tenant-b', 'customer', 'prospect', 'user-a', NULL, NULL, 0, NULL, 1, '2026-01-01', '2026-01-01');`);
    const principal: Principal = {
      tenantId: 'tenant-a',
      organizationId: 'entity-a',
      userId: 'user-a',
      zitadelUserId: 'subject',
      idpOrgId: 'idp',
      orgKind: 'staff',
      partyId: null,
      departmentId: null,
      roles: ['sales'],
      status: 'active',
      grants: new Map([['customer.read', 'all']]),
    };
    const execute = (where: SQL): Row[] => {
      const query = new PgDialect().sqlToQuery(where);
      const params: (string | number | null)[] = [];
      const text = query.sql.replace(/\$(\d+)/g, (_match, index: string) => {
        params.push(query.params[Number(index) - 1] as string | number | null);
        return '?';
      });
      return sqlite
        .prepare(
          `SELECT customers.id AS c_id, customers.tenant_id AS c_tenant_id,
                  customers.party_kind AS c_party_kind, customers.relationship AS c_relationship,
                  customers.owner_user_id AS c_owner_user_id, customers.merged_into_id AS c_merged_into_id,
                  customers.logo_document_id AS c_logo_document_id,
                  customers.reminders_opt_out AS c_reminders_opt_out,
                  customers.reminders_opt_out_reason AS c_reminders_opt_out_reason,
                  customers.version AS c_version,
                  parties.id AS p_id, parties.tenant_id AS p_tenant_id, parties.code AS p_code,
                  parties.legal_name AS p_legal_name, parties.website AS p_website,
                  parties.pan_vat_no AS p_pan_vat_no, parties.industry AS p_industry, parties.kind AS p_kind,
                  parties.vat_registered AS p_vat_registered, parties.address_line AS p_address_line,
                  parties.address_city AS p_address_city, parties.country AS p_country,
                  parties.default_currency AS p_default_currency
             FROM app.customers
             JOIN app.parties
               ON parties.tenant_id = customers.tenant_id AND parties.id = customers.id
            WHERE ${text.replaceAll(' ILIKE ', ' LIKE ')}`,
        )
        .all(...params);
    };
    const mapRow = (r: Row) => ({
      profile: {
        id: r['c_id'] as string,
        tenantId: r['c_tenant_id'] as string,
        partyKind: r['c_party_kind'] as string,
        relationship: r['c_relationship'] as string,
        ownerUserId: r['c_owner_user_id'] as string | null,
        mergedIntoId: r['c_merged_into_id'] as string | null,
        logoDocumentId: r['c_logo_document_id'] as string | null,
        remindersOptOut: Boolean(r['c_reminders_opt_out']),
        remindersOptOutReason: r['c_reminders_opt_out_reason'] as string | null,
        version: Number(r['c_version']),
        createdAt: new Date(0),
        updatedAt: new Date(0),
      },
      party: {
        id: r['p_id'] as string,
        tenantId: r['p_tenant_id'] as string,
        code: r['p_code'] as string,
        legalName: r['p_legal_name'] as string,
        website: r['p_website'] as string | null,
        panVatNo: r['p_pan_vat_no'] as string | null,
        industry: r['p_industry'] as string | null,
        kind: r['p_kind'] as string,
        vatRegistered: Boolean(r['p_vat_registered']),
        addressLine: r['p_address_line'] as string | null,
        addressCity: r['p_address_city'] as string | null,
        country: r['p_country'] as string,
        defaultCurrency: r['p_default_currency'] as string | null,
        createdAt: new Date(0),
        updatedAt: new Date(0),
      },
    });
    const db = {
      select: (fields?: unknown) => ({
        from: (table: unknown) => {
          // The list's owner-name and primary-phone reads query other tables; these customers have none.
          if (table !== customers) {
            return {
              innerJoin: () => ({ where: () => Promise.resolve([]) }),
              where: () => Promise.resolve([]),
            };
          }
          return {
            innerJoin: () => ({
              where: (where: SQL) => {
                const rows = execute(where);
                const isCount =
                  typeof fields === 'object' &&
                  fields !== null &&
                  fields !== undefined &&
                  Object.hasOwn(fields, 'n');
                if (isCount) return Promise.resolve([{ n: rows.length }]);
                const mapped = rows.map(mapRow);
                return {
                  orderBy: () => ({
                    limit: (limit: number) => ({
                      offset: (offset: number) =>
                        Promise.resolve(mapped.slice(offset, offset + limit)),
                    }),
                  }),
                };
              },
            }),
          };
        },
      }),
    };
    const service = new CustomersService(
      db as unknown as Db,
      {} as NumberingService,
      {} as AuthzService,
      {
        current: () => ({ scope: { tenantId: principal.tenantId }, principal }),
      } as CustomersCaller,
      {} as AuditService,
    );
    const controller = new CustomersController(service);
    const permission = Reflect.getMetadata(CAN_KEY, controller.list) as 'customer.read';
    expect(permission).toBe('customer.read');
    expect(can(principal, permission).allowed).toBe(true);
    const result = await controller.list({ q: 'Mountain', limit: '20' });
    expect(result.total).toBe(6);
    expect(result.items.map((c) => c.id)).toEqual(
      expect.arrayContaining(['mine', 'mine-5', 'other-owner']),
    );
    expect(result.items.map((c) => c.id)).not.toContain('other-tenant');
    expect((await controller.list({ q: 'Zz', limit: '20' })).items).toEqual([]);
    principal.grants = new Map([['customer.read', 'own']]);
    const own = await controller.list({ q: 'Mountain', limit: '1' });
    expect(own.items.map((c) => c.id)).toEqual(['mine']);
    // The total counts only what this caller may read: not other-owner, not the other tenant.
    expect(own.total).toBe(5);
    principal.grants = new Map();
    expect(can(principal, permission)).toEqual({ allowed: false, reason: 'no_permission' });
    expect((await controller.list({ q: 'Mo' })).items).toEqual([]);
  } finally {
    sqlite.close();
  }
});
