import 'reflect-metadata';

import { HTTP_CODE_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { RequestMethod } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import { CAN_KEY } from '../../../platform/authz/decorators';
import { GlReportsController } from './gl-reports.controller';

describe('GlReportsController', () => {
  it('uses report-read permission and a 200 POST for audited export', () => {
    expect(Reflect.getMetadata(CAN_KEY, GlReportsController.prototype.trialBalance)).toBe(
      'gl.report.read',
    );
    const handler = GlReportsController.prototype.exportTrialBalance;
    expect(Reflect.getMetadata(CAN_KEY, handler)).toBe('gl.report.read');
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe('reports/trial-balance/export');
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(RequestMethod.POST);
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, handler)).toBe(200);
  });
});
