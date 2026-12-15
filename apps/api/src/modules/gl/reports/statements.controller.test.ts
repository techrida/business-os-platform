import 'reflect-metadata';

import { BadRequestException, RequestMethod } from '@nestjs/common';
import { HTTP_CODE_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { describe, expect, it } from 'vitest';

import { CAN_KEY } from '../../../platform/authz/decorators';
import { StatementsController } from './statements.controller';

describe('StatementsController', () => {
  it('keeps P&L and balance-sheet reads on GET routes', () => {
    for (const [handler, path] of [
      [StatementsController.prototype.profitAndLoss, 'reports/profit-and-loss'],
      [StatementsController.prototype.balanceSheet, 'reports/balance-sheet'],
    ] as const) {
      expect(Reflect.getMetadata(CAN_KEY, handler)).toBe('gl.report.read');
      expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(path);
      expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(RequestMethod.GET);
    }
  });

  it('uses report-read permission and 200 POST routes for exports', () => {
    for (const [handler, path] of [
      [StatementsController.prototype.exportProfitAndLoss, 'reports/profit-and-loss/export'],
      [StatementsController.prototype.exportBalanceSheet, 'reports/balance-sheet/export'],
    ] as const) {
      expect(Reflect.getMetadata(CAN_KEY, handler)).toBe('gl.report.read');
      expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(path);
      expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(RequestMethod.POST);
      expect(Reflect.getMetadata(HTTP_CODE_METADATA, handler)).toBe(200);
    }
  });

  it('rejects the retired GET export flag with a bad request', () => {
    const statements = {
      profitAndLoss: () => Promise.resolve({}),
      balanceSheet: () => Promise.resolve({}),
      exportProfitAndLoss: () => Promise.resolve({}),
      exportBalanceSheet: () => Promise.resolve({}),
    };
    const controller = new StatementsController(statements as never, {} as never);

    expect(() =>
      controller.profitAndLoss({ from: '2026-07-01', to: '2026-07-31', export: '1' }),
    ).toThrow(BadRequestException);
    expect(() => controller.balanceSheet({ asOf: '2026-07-31', export: '1' })).toThrow(
      BadRequestException,
    );
  });
});
