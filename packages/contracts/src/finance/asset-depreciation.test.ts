import {
  ASSET_DEPRECIATION_RUN_STATUSES,
  ASSET_DISPOSAL_KINDS,
  ASSET_DISPOSAL_STATUSES,
} from './assets.js';
import { describe, expect, it } from 'vitest';
import {
  ASSET_DEPRECIATION_RUN_STATUSES as DB_ASSET_DEPRECIATION_RUN_STATUSES,
  ASSET_DISPOSAL_KINDS as DB_ASSET_DISPOSAL_KINDS,
  ASSET_DISPOSAL_STATUSES as DB_ASSET_DISPOSAL_STATUSES,
} from '../../../db/src/schema/assets-depreciation.js';
import { APPROVAL_FACTS } from '../approval-facts.js';

describe('asset depreciation contracts', () => {
  it('repeats the database enum lists', () => {
    expect(ASSET_DISPOSAL_KINDS).toEqual(DB_ASSET_DISPOSAL_KINDS);
    expect(ASSET_DISPOSAL_STATUSES).toEqual(DB_ASSET_DISPOSAL_STATUSES);
    expect(ASSET_DEPRECIATION_RUN_STATUSES).toEqual(DB_ASSET_DEPRECIATION_RUN_STATUSES);
  });

  it('lists the facts of both asset workflows', () => {
    expect(APPROVAL_FACTS.asset_depreciation_run?.map(({ key }) => key)).toEqual(['amountNpr']);
    const disposalFacts = APPROVAL_FACTS.asset_disposal ?? [];
    expect(disposalFacts.map(({ key }) => key)).toEqual(['amountNpr', 'kind']);
    expect(disposalFacts[1]?.options?.map(({ value }) => value)).toEqual(ASSET_DISPOSAL_KINDS);
  });
});
