// C1 for src/people/attendance.ts (P7 unit H17): the create bodies refuse blank and over-long values and unknown
// keys, the preview query refuses an unknown format and a filename with control characters, and a body it accepts
// gets the default filename. Pure: no I/O. Run with:
//   pnpm --filter @bos/contracts exec vitest run src/people/attendance.test.ts
import { describe, expect, it } from 'vitest';

import {
  CreateAttendanceDeviceBodySchema,
  CreateAttendanceDeviceUserBodySchema,
  PreviewAttendanceImportQuerySchema,
} from './attendance.js';

const UUID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';

describe('attendance contracts', () => {
  it('C1 bodies refuse blanks, bad formats and extra keys', () => {
    const device = { name: 'Front door', serialNo: 'SN-1', transport: 'file_import' };
    expect(CreateAttendanceDeviceBodySchema.safeParse(device).success).toBe(true);
    expect(CreateAttendanceDeviceBodySchema.safeParse({ ...device, name: ' ' }).success).toBe(
      false,
    );
    expect(
      CreateAttendanceDeviceBodySchema.safeParse({ ...device, serialNo: 'S'.repeat(81) }).success,
    ).toBe(false);
    expect(CreateAttendanceDeviceBodySchema.safeParse({ ...device, extra: true }).success).toBe(
      false,
    );

    expect(
      PreviewAttendanceImportQuerySchema.parse({ deviceId: UUID, format: 'zk_attlog' }),
    ).toEqual({ deviceId: UUID, format: 'zk_attlog', filename: 'attendance.dat' });
    expect(
      PreviewAttendanceImportQuerySchema.safeParse({ deviceId: UUID, format: 'xls' }).success,
    ).toBe(false);
    expect(
      PreviewAttendanceImportQuerySchema.safeParse({
        deviceId: UUID,
        format: 'zk_attlog',
        filename: 'a\u0001b',
      }).success,
    ).toBe(false);

    const mapping = { deviceUserId: '101', employeeId: UUID, effectiveFrom: '2026-12-01' };
    expect(CreateAttendanceDeviceUserBodySchema.safeParse(mapping).success).toBe(true);
    expect(
      CreateAttendanceDeviceUserBodySchema.safeParse({ ...mapping, deviceUserId: '' }).success,
    ).toBe(false);
  });
});
