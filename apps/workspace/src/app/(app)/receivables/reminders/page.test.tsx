import { DEFAULT_REMINDER_RULES } from '@bos/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import RemindersPage from './page';

vi.mock('server-only', () => ({}));
const mocks = vi.hoisted(() => ({
  getSetting: vi.fn(),
  getReminderPreview: vi.fn(),
  getPermissionCheck: vi.fn(),
}));
vi.mock('@/lib/bff', () => ({ requireStaffSession: () => Promise.resolve({ accessToken: 't' }) }));
vi.mock('@/lib/api-admin', () => ({ getSetting: mocks.getSetting }));
vi.mock('@/lib/api-receivables', () => ({ getReminderPreview: mocks.getReminderPreview }));
vi.mock('@/lib/live-permissions', () => ({ getPermissionCheck: mocks.getPermissionCheck }));
vi.mock('./actions', () => ({ saveReminderRulesAction: vi.fn() }));
beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSetting.mockResolvedValue({ value: DEFAULT_REMINDER_RULES, version: null });
  mocks.getReminderPreview.mockResolvedValue({
    subject: 'Payment reminder for Sample Customer',
    text: 'Sample',
    switchOn: false,
  });
  mocks.getPermissionCheck.mockResolvedValue((p: string) => p === 'settings.finance.write');
});
it('shows the rules, the preview and the switched-off notice', async () => {
  const html = renderToStaticMarkup(await RemindersPage());
  expect(html).toContain('Reminders');
  expect(html.match(/Days from the due date<\//g)).toHaveLength(5);
  for (const offset of [-3, 1, 7, 15, 30]) expect(html).toContain(`value="${offset}"`);
  expect(html).toContain('Reminder emails are switched off');
  expect(html).toContain('Subject: Payment reminder for Sample Customer');
});

it('without access, no API call', async () => {
  mocks.getPermissionCheck.mockResolvedValue(() => false);
  const html = renderToStaticMarkup(await RemindersPage());
  expect(html).toContain('Your roles do not include reminder settings');
  expect(mocks.getSetting).not.toHaveBeenCalled();
  expect(mocks.getReminderPreview).not.toHaveBeenCalled();
});
