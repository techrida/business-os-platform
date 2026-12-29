// Unit tests of ClientCatalogController: GET needs catalogue.read, PUT needs catalogue.write.
import 'reflect-metadata';

import { describe, expect, it } from 'vitest';

import { CAN_KEY } from '../../platform/authz/decorators';
import { ClientCatalogController } from './client-catalog.controller';

describe('client catalog routes', () => {
  it('reads need catalogue.read and writes need catalogue.write', () => {
    expect(Reflect.getMetadata(CAN_KEY, ClientCatalogController.prototype.get)).toBe(
      'catalogue.read',
    );
    expect(Reflect.getMetadata(CAN_KEY, ClientCatalogController.prototype.update)).toBe(
      'catalogue.write',
    );
  });
});
