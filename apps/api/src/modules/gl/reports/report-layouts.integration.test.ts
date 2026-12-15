import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import type { CreateReportLayoutBody } from '@bos/contracts';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import { createLoaderHarness, type LoaderHarness, type World } from '../loaders/test/harness';
import { ReportLayoutsService } from './report-layouts.service';

let harness: LoaderHarness;
let world: World;
let current: World;
const auditRows: { action: string; entityType: string; entityId: string; meta?: unknown }[] = [];

const principal = {
  get grants() {
    return new Map();
  },
};
const caller = {
  current: () => ({ scope: current.scope, actor: current.user, principal }),
};
const audit = {
  record: vi.fn((_tx: unknown, entry: (typeof auditRows)[number]) => {
    auditRows.push(entry);
    return Promise.resolve(undefined);
  }),
} as unknown as AuditService;

beforeAll(async () => {
  harness = await createLoaderHarness(drizzle);
  world = await harness.newWorld();
  current = world;
  await harness.seedBooks(world);
});

afterAll(async () => {
  await harness?.stop();
});

describe('report layout creation', () => {
  it('creates from the template or a copy, numbered per kind', async () => {
    const service = new ReportLayoutsService(harness.db, caller as never, audit);
    const templateBody: CreateReportLayoutBody = {
      kind: 'profit_and_loss',
      name: 'Profit and loss template',
    };

    const first = await service.create(templateBody, randomUUID());
    const second = await service.create(
      { ...templateBody, name: 'Copied profit and loss', copyFromId: first.id },
      randomUUID(),
    );

    expect([first.layoutNo, second.layoutNo]).toEqual([1, 2]);
    expect([first.status, second.status]).toEqual(['draft', 'draft']);
    expect([first.isExample, second.isExample]).toEqual([true, true]);
    expect(
      second.lines.map(({ lineNo, label, parentLineNo, kind, selector, sign }) => ({
        lineNo,
        label,
        parentLineNo,
        kind,
        selector,
        sign,
      })),
    ).toEqual(
      first.lines.map(({ lineNo, label, parentLineNo, kind, selector, sign }) => ({
        lineNo,
        label,
        parentLineNo,
        kind,
        selector,
        sign,
      })),
    );
    expect(
      auditRows.filter(
        (entry) =>
          entry.action === 'gl.report_layout.saved' && entry.entityType === 'report_layouts',
      ),
    ).toHaveLength(2);
  });
});
