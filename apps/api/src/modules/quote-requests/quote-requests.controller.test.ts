// Unit tests of the quote request route permissions and the portal/staff separation.
import 'reflect-metadata';

import { describe, expect, it } from 'vitest';

import { CAN_KEY } from '../../platform/authz/decorators';
import { PortalQuoteRequestsController } from './portal-quote-requests.controller';
import { QuoteRequestsController } from './quote-requests.controller';

describe('quote request routes', () => {
  it('portal reads need portal.quotation.read and submit/update need portal.quotation.respond', () => {
    expect(Reflect.getMetadata(CAN_KEY, PortalQuoteRequestsController.prototype.catalog)).toBe(
      'portal.quotation.read',
    );
    expect(Reflect.getMetadata(CAN_KEY, PortalQuoteRequestsController.prototype.list)).toBe(
      'portal.quotation.read',
    );
    expect(Reflect.getMetadata(CAN_KEY, PortalQuoteRequestsController.prototype.get)).toBe(
      'portal.quotation.read',
    );
    expect(Reflect.getMetadata(CAN_KEY, PortalQuoteRequestsController.prototype.create)).toBe(
      'portal.quotation.respond',
    );
    expect(Reflect.getMetadata(CAN_KEY, PortalQuoteRequestsController.prototype.update)).toBe(
      'portal.quotation.respond',
    );
  });

  it('staff read needs quotation.read and dismiss/convert need quotation.draft', () => {
    expect(Reflect.getMetadata(CAN_KEY, QuoteRequestsController.prototype.list)).toBe(
      'quotation.read',
    );
    expect(Reflect.getMetadata(CAN_KEY, QuoteRequestsController.prototype.get)).toBe(
      'quotation.read',
    );
    expect(Reflect.getMetadata(CAN_KEY, QuoteRequestsController.prototype.dismiss)).toBe(
      'quotation.draft',
    );
    expect(Reflect.getMetadata(CAN_KEY, QuoteRequestsController.prototype.markConverted)).toBe(
      'quotation.draft',
    );
  });
});
