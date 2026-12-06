// The daily upload budget at the document content upload (X-S08 8k, R-22): a person's upload is charged after it is
// authorized and before any byte is read; a refused upload and a generated file are not charged. Unit level with
// fakes; the budget itself is in api-clients/upload-budget.integration.test.ts.
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';

import { HttpException, NotFoundException } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { describe, expect, it, vi } from 'vitest';

import type { UploadBudget } from '../api-clients/upload-budget';
import type { Db, DbTransaction } from '../db/tx';
import type { DocumentOwnerPolicy } from './documents.ports';
import { DocumentsService } from './documents.service';
import type { SignedLinks } from './signed-link';
import type { StorageAdapter } from './storage.adapter';

const TENANT = randomUUID();
const ORG = randomUUID();
const USER = randomUUID();
const OWNER_ID = randomUUID();
const DOCUMENT_ID = randomUUID();
const VERSION_ID = randomUUID();
const SIZE = 5;
const scope = { tenantId: TENANT, organizationId: ORG };
const user = { kind: 'user' as const, id: USER, correlationId: 'c-1' };
const system = { kind: 'system' as const, id: 'system:quotation.pdf', correlationId: 'c-2' };
const OVER_BUDGET = 'This company has used its upload allowance for today. Try again tomorrow.';

/** A service whose version lookup finds `found` (or nothing), with a budget that refuses every charge. */
function setup(found: boolean, actor: { kind: string; id: string }) {
  const version = {
    id: VERSION_ID,
    documentId: DOCUMENT_ID,
    tenantId: TENANT,
    organizationId: ORG,
    status: 'awaiting_content',
    uploadedBy: USER,
    sizeBytes: SIZE,
    storageKey: `${TENANT}/${VERSION_ID}`,
  };
  const rows = found ? [{ version, ownerType: 'quotation', ownerId: OWNER_ID }] : [];
  const chain = {
    from: () => chain,
    innerJoin: () => chain,
    where: () => chain,
    limit: () => chain,
    then: (resolve: (r: unknown[]) => unknown) => Promise.resolve(rows).then(resolve),
    for: () => Promise.resolve(rows),
  };
  const tx = {
    execute: vi.fn().mockResolvedValue({
      rows: [
        { tenant_id: TENANT, organization_id: ORG, actor_id: actor.id, actor_kind: actor.kind },
      ],
    }),
    select: vi.fn(() => chain),
  };
  const db = {
    transaction: (fn: (t: DbTransaction) => Promise<unknown>) => fn(tx as unknown as DbTransaction),
  };
  const storage = {
    reserveStaging: vi.fn(),
    writeStaging: vi.fn().mockRejectedValue(new Error('stop after the charge point')),
    removeStaging: vi.fn(),
  };
  const budget = {
    charge: vi.fn().mockRejectedValue(new HttpException(OVER_BUDGET, 429)),
  };
  const svc = new DocumentsService(
    db as unknown as Db,
    storage as unknown as StorageAdapter,
    {} as SignedLinks,
    { add: vi.fn() } as unknown as Queue,
    { assert: vi.fn() },
    { record: vi.fn().mockResolvedValue(undefined) },
    undefined,
    undefined,
    budget as unknown as UploadBudget,
  );
  const policy: DocumentOwnerPolicy = {
    ownerType: 'quotation',
    resource: (s) => Promise.resolve({ ...s }),
    canAttach: vi.fn().mockResolvedValue(true),
    allowsSystemActor: vi.fn().mockResolvedValue(true),
  };
  svc.registerOwner(policy);
  return { svc, storage, budget };
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error('expected a rejection');
    },
    (e: unknown) => e,
  );
}

describe('DocumentsService and the upload budget', () => {
  it("U3 a person's upload is charged after it is authorized; a refused or generated upload is not", async () => {
    // (a) The uploader of an awaiting_content version: charged once, refused before a byte is read.
    const a = setup(true, user);
    const over = await rejection(
      a.svc.receiveContent(VERSION_ID, Readable.from(Buffer.alloc(SIZE)), SIZE, {
        documentId: DOCUMENT_ID,
        who: { scope, actor: user },
      }),
    );
    expect(over).toBeInstanceOf(HttpException);
    expect((over as HttpException).getStatus()).toBe(429);
    expect(a.budget.charge).toHaveBeenCalledTimes(1);
    expect(a.budget.charge).toHaveBeenCalledWith(scope, SIZE);
    expect(a.storage.writeStaging).not.toHaveBeenCalled();
    // The reserved staging file is removed (the finally of receiveInternal).
    expect(a.storage.removeStaging).toHaveBeenCalled();

    // (b) A version id the database does not find: refused by authorize, never charged.
    const b = setup(false, user);
    const missing = await rejection(
      b.svc.receiveContent(VERSION_ID, Readable.from(Buffer.alloc(SIZE)), SIZE, {
        documentId: DOCUMENT_ID,
        who: { scope, actor: user },
      }),
    );
    expect(missing).toBeInstanceOf(NotFoundException);
    expect(b.budget.charge).not.toHaveBeenCalled();

    // (c) A generated file under a system actor: past the charge point (it reaches the staging write), never charged.
    const c = setup(true, system);
    await rejection(
      c.svc.receiveGenerated(
        { documentId: DOCUMENT_ID, versionId: VERSION_ID },
        { filename: 'Q-1.pdf', declaredMime: 'application/pdf', bytes: Buffer.alloc(SIZE) },
        { scope, actor: system },
      ),
    );
    expect(c.storage.writeStaging).toHaveBeenCalledTimes(1);
    expect(c.budget.charge).not.toHaveBeenCalled();
  });
});
