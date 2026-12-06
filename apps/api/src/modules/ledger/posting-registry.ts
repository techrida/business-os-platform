// Pure checks of a parsed posting event against the registry of @bos/contracts (P7 unit F01). Used by
// LedgerService.recordPosting before anything is read or written.
import {
  AS_BUILT_POSTING_EVENT_TYPES,
  postingEventType,
  type PostingEventV2,
} from '@bos/contracts';
import Decimal from 'decimal.js';

import { LedgerError } from './ledger-error';

const AS_BUILT: ReadonlySet<string> = new Set(AS_BUILT_POSTING_EVENT_TYPES);

export function assertRegisteredPosting(event: PostingEventV2): void {
  const { eventType } = event;
  if (AS_BUILT.has(eventType)) {
    throw new LedgerError(
      'posting_event_unknown',
      `${eventType} is an as-built event; write it with recordEvent`,
      { eventType },
    );
  }
  const type = postingEventType(eventType);
  if (type === undefined) {
    throw new LedgerError(
      'posting_event_unknown',
      `posting event type ${eventType} is not registered`,
      { eventType },
    );
  }
  if (!type.sourceTypes.includes(event.sourceType)) {
    throw new LedgerError(
      'posting_event_unknown',
      `source type ${event.sourceType} is not declared for ${eventType}`,
      { eventType, sourceType: event.sourceType },
    );
  }
  if (event.reverses) {
    if (event.components.length > 0) {
      throw new LedgerError('posting_components_invalid', 'a reversal carries no components', {
        eventType,
      });
    }
    return;
  }
  if (event.components.length === 0) {
    throw new LedgerError(
      'posting_components_invalid',
      `${eventType} needs at least one component`,
      {
        eventType,
      },
    );
  }
  const declared = new Set(type.components.map((c) => c.key));
  for (const { key } of event.components) {
    if (!declared.has(key)) {
      throw new LedgerError(
        'posting_components_invalid',
        `component ${key} is not declared for ${eventType}`,
        { eventType, key },
      );
    }
  }
  const sent = new Set(event.components.map((c) => c.key));
  for (const { key, required } of type.components) {
    if (required && !sent.has(key)) {
      throw new LedgerError(
        'posting_components_invalid',
        `component ${key} is required for ${eventType}`,
        { eventType, key },
      );
    }
  }
}

export function assertPostingFx(event: PostingEventV2): void {
  if (event.currency === 'NPR') {
    if (!new Decimal(event.fxRate).eq(1)) {
      throw new LedgerError('posting_fx_invalid', 'an NPR event has fxRate 1', {
        fxRate: event.fxRate,
      });
    }
    return;
  }
  if (!new Decimal(event.fxRate).gt(0)) {
    throw new LedgerError('posting_fx_invalid', `a ${event.currency} event has an fxRate above 0`, {
      fxRate: event.fxRate,
    });
  }
  if ((event.fxSource ?? '').trim() === '' || event.fxDate == null) {
    throw new LedgerError(
      'posting_fx_invalid',
      `a ${event.currency} event needs fxSource and fxDate`,
      { currency: event.currency },
    );
  }
}
