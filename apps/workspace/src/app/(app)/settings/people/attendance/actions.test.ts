import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';
import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
const cache = vi.hoisted(() => ({ revalidatePath: vi.fn() }));
vi.mock('next/cache', () => cache);
const session = { accessToken: 't', orgKind: 'staff', roles: ['hr'] } as Session;
const guard = vi.hoisted(() => ({ requireSection: vi.fn() }));
vi.mock('../../guard', () => guard);
const api = vi.hoisted(() => ({
  createAttendanceDevice: vi.fn(),
  updateAttendanceDevice: vi.fn(),
  createAttendanceDeviceUser: vi.fn(),
  updateAttendanceDeviceUser: vi.fn(),
}));
vi.mock('@/lib/api-attendance-imports', () => api);
const admin = vi.hoisted(() => ({ putSetting: vi.fn() }));
vi.mock('@/lib/api-admin', () => admin);

const {
  createDeviceAction,
  createMappingAction,
  saveCheckinPolicyAction,
  saveConsentTextAction,
} = await import('./actions');
const { DEVICE_SERIAL_TAKEN, MAPPING_OVERLAP } =
  await import('@/components/people/labels/attendance');
const { IDLE } = await import('../../action-state');

const EMPLOYEE = '22222222-2222-4222-8222-222222222222';

const form = (values: Record<string, string>): FormData => {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
};

const errorBody = (code: string, message: string) => ({
  error: { code, message, correlationId: 'c1' },
});

beforeEach(() => {
  vi.clearAllMocks();
  guard.requireSection.mockResolvedValue(session);
  admin.putSetting.mockResolvedValue({ version: 4 });
});

describe('attendance settings actions', () => {
  it('PA2 device, mapping and setting actions send the right bodies and show refusals under fields', async () => {
    api.createAttendanceDevice.mockRejectedValueOnce(
      new ApiError(409, 'x', errorBody('device_serial_taken', DEVICE_SERIAL_TAKEN)),
    );
    const device = await createDeviceAction(
      IDLE,
      form({ name: 'Front door', serialNo: 'SN-1', model: '', location: '' }),
    );
    expect(api.createAttendanceDevice).toHaveBeenCalledWith(session, {
      name: 'Front door',
      serialNo: 'SN-1',
      model: null,
      location: null,
      transport: 'file_import',
    });
    expect(device.fieldErrors?.serialNo).toBe(DEVICE_SERIAL_TAKEN);

    api.createAttendanceDeviceUser.mockRejectedValueOnce(
      new ApiError(409, 'x', errorBody('assignment_overlap', MAPPING_OVERLAP)),
    );
    const mapping = await createMappingAction(
      IDLE,
      form({
        deviceId: '',
        deviceUserId: '101',
        employeeId: EMPLOYEE,
        effectiveFrom: '2026-12-01',
        effectiveTo: '',
      }),
    );
    expect(api.createAttendanceDeviceUser).toHaveBeenCalledWith(session, {
      deviceId: null,
      deviceUserId: '101',
      employeeId: EMPLOYEE,
      effectiveFrom: '2026-12-01',
      effectiveTo: null,
    });
    expect(mapping.fieldErrors?.effectiveFrom).toBe(MAPPING_OVERLAP);

    const consent = await saveConsentTextAction(IDLE, form({ text: '', expectedVersion: '3' }));
    expect(admin.putSetting).toHaveBeenCalledWith(
      session,
      'people.attendance.consent_text',
      '',
      3,
    );
    expect(consent).toEqual({ status: 'ok', message: 'Web check-in is off.' });

    const policy = await saveCheckinPolicyAction(
      IDLE,
      form({ photoRequired: 'on', expectedVersion: '' }),
    );
    expect(admin.putSetting).toHaveBeenLastCalledWith(
      session,
      'people.attendance.checkin_policy',
      { photoRequired: true, locationRequired: false },
      null,
    );
    expect(policy).toEqual({ status: 'ok', message: 'Check-in rules saved.' });
  });
});
