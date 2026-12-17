import { describe, expect, it, vi } from 'vitest';

import {
  issueHeading,
  ISSUE_PURPOSE_LABEL,
  ISSUE_STATUS_LABEL,
  quantityText,
  serialCount,
  wholeUndoLines,
} from './model';

const serialApi = vi.hoisted(() => ({ listStockSerials: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/api-serials', () => serialApi);
import { serialIdsFor } from '@/lib/inventory-serials.server';

const id = '11111111-1111-4111-8111-111111111111';

describe('issue screen model', () => {
  it('labels issue statuses and purposes', () => {
    expect(ISSUE_STATUS_LABEL).toEqual({
      draft: 'Draft',
      posted: 'Posted',
      discarded: 'Discarded',
    });
    expect(ISSUE_PURPOSE_LABEL).toEqual({
      project: 'Project',
      internal_use: 'Internal use',
      fixed_asset: 'Fixed asset',
    });
    expect(issueHeading({ number: null, isReversal: false })).toBe('Draft issue');
    expect(issueHeading({ number: 'ISS-2', isReversal: false })).toBe('Issue ISS-2');
    expect(issueHeading({ number: 'ISS-3', isReversal: true })).toBe('Undo ISS-3');
  });

  it('formats quantities and counts whole serial units', () => {
    expect(quantityText('4.0000')).toBe('4');
    expect(quantityText('2.5000')).toBe('2.5');
    expect(quantityText('0.0000')).toBe('0');
    expect(serialCount('2.0000')).toBe(2);
    expect(serialCount('2.5')).toBe(0);
  });

  it('builds a full undo request from the shown lines and serial units', () => {
    expect(
      wholeUndoLines({
        id,
        number: 'ISS-1',
        purpose: 'internal_use',
        projectId: null,
        projectName: null,
        departmentName: 'Ops',
        warehouseCode: 'MAIN',
        status: 'posted',
        occurredOn: '2026-12-15',
        isReversal: false,
        costCenterId: null,
        departmentId: id,
        warehouseId: id,
        reversesIssueId: null,
        reversesIssueNumber: null,
        reason: null,
        postedAt: '2026-12-15T00:00:00.000Z',
        version: 2,
        can: { edit: false, post: false, discard: false, reverse: true },
        lines: [
          {
            id,
            lineNo: 1,
            itemId: id,
            itemCode: 'LAP',
            itemName: 'Laptop',
            tracking: 'serial',
            unitCode: 'ea',
            locationId: id,
            locationCode: 'MAIN',
            batchId: null,
            batchNo: null,
            quantity: '1.0000',
            reversedQuantity: '0.0000',
            serials: [{ id, serialNo: 'SN-1' }],
          },
        ],
      }),
    ).toEqual([{ issueLineId: id, quantity: '1.0000', serialIds: [id] }]);
  });

  it('resolves serial numbers case-insensitively and reports missing numbers', async () => {
    serialApi.listStockSerials.mockResolvedValue({
      items: [{ id, serialNo: 'SN-1' }],
      total: 1,
    });
    await expect(
      serialIdsFor({} as never, { itemId: id, locationId: id, serialNos: ['sn-1', 'SN-X'] }),
    ).resolves.toEqual({ ids: [id], missing: ['SN-X'] });
    expect(serialApi.listStockSerials).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        itemId: id,
        locationId: id,
        status: ['in_stock'],
        limit: 100,
        offset: 0,
      }),
    );
  });
});
