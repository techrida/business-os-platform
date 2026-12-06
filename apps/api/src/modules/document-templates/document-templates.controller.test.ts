// The template library's routes (unit C11): `preview` is declared before `:id`, the writes and the preview need
// templates.manage, and the reads are open to any signed-in staff user (the service refuses the portal).
// Run: pnpm --filter @bos/api exec vitest run src/modules/document-templates/document-templates.controller.test.ts
import 'reflect-metadata';

import { describe, expect, it } from 'vitest';

import { ANY_AUTHENTICATED_KEY, CAN_KEY } from '../../platform/authz/decorators';
import { DocumentTemplateFieldsController } from './document-template-fields.controller';
import { DocumentTemplatesController } from './document-templates.controller';

describe('DocumentTemplatesController', () => {
  it('routes and permissions', () => {
    const proto = DocumentTemplatesController.prototype;
    const names = Object.getOwnPropertyNames(proto);
    expect(names.indexOf('preview')).toBeGreaterThan(-1);
    expect(names.indexOf('preview')).toBeLessThan(names.indexOf('get'));
    for (const handler of [
      proto.create,
      proto.update,
      proto.publish,
      proto.setDefault,
      proto.retire,
      proto.discard,
      proto.preview,
      DocumentTemplateFieldsController.prototype.fields,
    ]) {
      expect(Reflect.getMetadata(CAN_KEY, handler)).toBe('templates.manage');
    }
    for (const handler of [proto.list, proto.get]) {
      expect(Reflect.getMetadata(CAN_KEY, handler)).toBeUndefined();
      expect(Reflect.getMetadata(ANY_AUTHENTICATED_KEY, handler)).toBe(true);
    }
  });
});
