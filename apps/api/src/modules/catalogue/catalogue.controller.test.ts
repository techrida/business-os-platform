// Route permissions of the catalogue controllers (P7 S20): reads need catalogue.read, writes catalogue.write,
// prices catalogue.price.write. Metadata only; the services run on Postgres in the integration tests.
import 'reflect-metadata';

import { describe, expect, it } from 'vitest';

import { CAN_KEY } from '../../platform/authz/decorators';
import { CatalogueCategoriesController } from './catalogue-categories.controller';
import { CatalogueItemsController, CatalogueOptionsController } from './catalogue-items.controller';

const permissionsOf = (controller: { prototype: object }): Record<string, unknown> => {
  const proto = controller.prototype as Record<string, unknown>;
  return Object.fromEntries(
    Object.getOwnPropertyNames(proto)
      .filter((name) => name !== 'constructor')
      .map((name) => [name, Reflect.getMetadata(CAN_KEY, proto[name] as object)]),
  );
};

describe('catalogue routes', () => {
  it('reads need catalogue.read, writes catalogue.write, prices catalogue.price.write', () => {
    expect(permissionsOf(CatalogueItemsController)).toEqual({
      list: 'catalogue.read',
      get: 'catalogue.read',
      create: 'catalogue.write',
      update: 'catalogue.write',
      retire: 'catalogue.write',
      restore: 'catalogue.write',
      addPrice: 'catalogue.price.write',
    });
    expect(permissionsOf(CatalogueCategoriesController)).toEqual({
      list: 'catalogue.read',
      create: 'catalogue.write',
      update: 'catalogue.write',
    });
    expect(permissionsOf(CatalogueOptionsController)).toEqual({ itemOptions: 'catalogue.write' });
  });
});
