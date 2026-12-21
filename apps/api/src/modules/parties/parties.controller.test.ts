import 'reflect-metadata';

import { Reflector } from '@nestjs/core';
import { describe, expect, it } from 'vitest';

import { ANY_AUTHENTICATED_KEY, CAN_KEY } from '../../platform/authz/decorators';
import { PartiesController } from './parties.controller';

const markerOf = (method: keyof PartiesController): unknown => {
  const handler = PartiesController.prototype[method] as (...args: never[]) => unknown;
  return new Reflector().getAllAndOverride<unknown>(CAN_KEY, [handler, PartiesController]);
};

const anyOf = (method: keyof PartiesController): unknown => {
  const handler = PartiesController.prototype[method] as (...args: never[]) => unknown;
  return new Reflector().getAllAndOverride<unknown>(ANY_AUTHENTICATED_KEY, [
    handler,
    PartiesController,
  ]);
};

describe('PartiesController route policies', () => {
  it('guards reads with partners.read', () => {
    expect(markerOf('list')).toBe('partners.read');
    expect(markerOf('get')).toBe('partners.read');
    expect(markerOf('listContacts')).toBe('partners.read');
    expect(markerOf('getReadiness')).toBe('partners.read');
  });

  it('marks writes as authenticated so the service can apply R-3 per role', () => {
    for (const method of [
      'create',
      'update',
      'attachRole',
      'createContact',
      'updateContact',
      'removeContact',
    ] as const) {
      expect(markerOf(method), method).toBeUndefined();
      expect(anyOf(method), method).toBe(true);
    }
  });
});
