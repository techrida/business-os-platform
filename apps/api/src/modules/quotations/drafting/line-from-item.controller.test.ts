// Unit test of the line-from-item route, with the database and caller faked: a bad query is a 400 before either is
// touched, and the route carries its permission marker. The rule behind it is in line-items.integration.test.ts.
import 'reflect-metadata';

import { BadRequestException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { describe, expect, it, vi } from 'vitest';

import { CAN_KEY } from '../../../platform/authz/decorators';
import { findUnmarkedRoutes } from '../../../platform/authz/route-policy.check';
import { DB } from '../../../platform/db/db.module';
import { DraftingCaller } from './drafting.caller';
import { LineFromItemController } from './line-from-item.controller';

describe('LineFromItemController', () => {
  async function setup() {
    const db = { transaction: vi.fn() };
    const caller = { current: vi.fn() };
    const moduleRef = await Test.createTestingModule({
      controllers: [LineFromItemController],
      providers: [
        { provide: DB, useValue: db },
        { provide: DraftingCaller, useValue: caller },
      ],
    }).compile();
    return { db, caller, moduleRef, controller: moduleRef.get(LineFromItemController) };
  }

  it('parses the query and answers 400 for a bad one', async () => {
    const { db, caller, moduleRef, controller } = await setup();
    expect(() => controller.fromItem({ catalogItemId: 'x', currency: 'NPR' })).toThrow(
      BadRequestException,
    );
    expect(db.transaction).not.toHaveBeenCalled();
    expect(caller.current).not.toHaveBeenCalled();
    await moduleRef.close();
  });

  it('needs quotation.draft and has no route without a permission marker', async () => {
    const { moduleRef } = await setup();
    expect(Reflect.getMetadata(CAN_KEY, LineFromItemController.prototype.fromItem)).toBe(
      'quotation.draft',
    );
    expect(findUnmarkedRoutes(moduleRef)).toEqual([]);
    await moduleRef.close();
  });
});
