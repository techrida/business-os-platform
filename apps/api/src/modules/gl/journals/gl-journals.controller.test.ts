import 'reflect-metadata';

import { HTTP_CODE_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { RequestMethod } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import { CAN_KEY } from '../../../platform/authz/decorators';
import { GlJournalsController } from './gl-journals.controller';

describe('GlJournalsController', () => {
  it('K1 assigns the journal permissions and audited export route statuses', () => {
    const routes: [keyof GlJournalsController, string][] = [
      ['list', 'gl.journal.read'],
      ['export', 'gl.journal.read'],
      ['get', 'gl.journal.read'],
      ['repost', 'gl.books.manage'],
      ['ledger', 'gl.journal.read'],
      ['exportLedger', 'gl.journal.read'],
    ];
    for (const [method, permission] of routes)
      expect(Reflect.getMetadata(CAN_KEY, GlJournalsController.prototype[method])).toBe(permission);
    for (const [method, path] of [
      ['export', 'journals/export'],
      ['exportLedger', 'accounts/:id/ledger/export'],
    ] as const) {
      const handler = GlJournalsController.prototype[method];
      expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(path);
      expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(RequestMethod.POST);
      expect(Reflect.getMetadata(HTTP_CODE_METADATA, handler)).toBe(200);
    }
  });
});
