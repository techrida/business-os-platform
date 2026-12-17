import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';
import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
  usePathname: () => '/settings/people/attendance',
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/components/ui/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const session = { accessToken: 't', orgKind: 'staff', roles: ['hr'] } as Session;
const guard = vi.hoisted(() => ({ requireSection: vi.fn() }));
vi.mock('../../guard', () => guard);

const api = vi.hoisted(() => ({
  listAttendanceDevices: vi.fn(),
  listAttendanceDeviceUsers: vi.fn(),
  listUnmappedDeviceUsers: vi.fn(),
  createAttendanceDevice: vi.fn(),
  updateAttendanceDevice: vi.fn(),
  createAttendanceDeviceUser: vi.fn(),
  updateAttendanceDeviceUser: vi.fn(),
}));
vi.mock('@/lib/api-attendance-imports', () => api);

const admin = vi.hoisted(() => ({ getSetting: vi.fn(), putSetting: vi.fn() }));
vi.mock('@/lib/api-admin', () => admin);

const employees = vi.hoisted(() => ({ listEmployees: vi.fn() }));
vi.mock('@/lib/api-employees', () => employees);

const { default: AttendanceSettingsPage } = await import('./page');

const render = async () => renderToStaticMarkup((await AttendanceSettingsPage()) as ReactElement);
const HTML_ENTITIES: Record<string, string> = {
  '&#x27;': "'",
  '&amp;': '&',
  '&quot;': '"',
};
const visible = (html: string) =>
  html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#x27;|&amp;|&quot;/g, (entity) => HTML_ENTITIES[entity] ?? entity)
    .replace(/\s+/g, ' ');
const headings = (html: string) =>
  [...html.matchAll(/<h2[^>]*>(.*?)<\/h2>/g)].map((match) => match[1]);

const ID = '11111111-1111-4111-8111-111111111111';
const EMP = '22222222-2222-4222-8222-222222222222';

const device = {
  id: ID,
  name: 'Front door',
  serialNo: 'SN-1',
  model: null,
  location: 'Lobby',
  transport: 'file_import',
  status: 'active',
  lastImportAt: null,
  lastSeenAt: null,
  createdBy: ID,
  version: 1,
  createdAt: '2026-12-07T06:00:00.000Z',
  updatedAt: '2026-12-07T06:00:00.000Z',
};

beforeEach(() => {
  vi.clearAllMocks();
  guard.requireSection.mockResolvedValue(session);
  api.listAttendanceDevices.mockResolvedValue([device]);
  api.listAttendanceDeviceUsers.mockResolvedValue([]);
  api.listUnmappedDeviceUsers.mockResolvedValue([]);
  employees.listEmployees.mockResolvedValue({
    items: [{ id: EMP, displayName: 'Asha Rai', employeeNo: 'E-1', positionTitle: 'Operator' }],
    total: 1,
  });
  admin.getSetting.mockImplementation((_session: unknown, key: string) =>
    Promise.resolve(
      key === 'people.attendance.consent_text'
        ? { key, value: '', version: null }
        : { key, value: { photoRequired: true, locationRequired: true }, version: null },
    ),
  );
});

describe('Settings > People > Attendance page', () => {
  it('PG2 the settings page shows the four cards; a failing card shows its error alone', async () => {
    const html = await render();
    const text = visible(html);
    expect(guard.requireSection).toHaveBeenCalledWith('people.attendance-setup');
    expect(headings(html)).toEqual(['Devices', 'Device users', 'Consent text', 'Check-in rules']);
    expect(text).toContain('Front door');
    expect(text).toContain('Web check-in is off');

    api.listUnmappedDeviceUsers.mockRejectedValue(new ApiError(403, 'forbidden'));
    const partial = await render();
    expect(visible(partial)).toContain(
      "You don't have permission to view unmapped attendance device users.",
    );
    expect(visible(partial)).toContain('Front door');
  });
});
