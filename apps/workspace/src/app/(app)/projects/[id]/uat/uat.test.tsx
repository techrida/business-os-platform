// @vitest-environment jsdom
import { act } from 'react';
import { click, fill, mountForm } from '@/test/form-interactions';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UatObservationDto, UatSessionDto } from '@bos/contracts';
import { UatView } from './_components/uat-view';

vi.mock('./actions', () => ({ mutateUat: vi.fn() }));
vi.mock('@/components/pm/pm-document-upload', () => ({ PmDocumentUpload: () => null }));
vi.mock('@/components/ui/file-preview-dialog', () => ({ FilePreviewDialog: () => null }));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const observation: UatObservationDto = {
  id: id(3),
  testCaseId: null,
  severity: 'critical',
  status: 'open',
  description: 'Checkout fails',
  documentIds: [],
  waiverApprovalRequestId: null,
  createdAt: '2026-11-30T09:00:00Z',
};
const packageDto: UatSessionDto = {
  id: id(2),
  projectId: id(1),
  title: 'Checkout acceptance',
  milestoneId: null,
  status: 'accepted_with_observations',
  testCases: [],
  observations: [observation],
  sentAt: null,
  signedOffAt: null,
  signedOffByUserId: null,
  documentIds: [],
  version: 2,
};
let mounted: Awaited<ReturnType<typeof mountForm>>;
async function show(overrides: Partial<Parameters<typeof UatView>[0]> = {}) {
  mounted = await mountForm(
    <UatView
      projectId={id(1)}
      sessions={[packageDto]}
      milestones={[]}
      files={{}}
      approvals={{}}
      names={{}}
      capabilities={{ write: true, submit: true, waiver: true, upload: false }}
      {...overrides}
    />,
  );
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
});
afterEach(async () => {
  await mounted?.unmount();
  document.body.innerHTML = '';
});

function button(name: string) {
  return Array.from(document.querySelectorAll('button')).find(
    (el) => (el.getAttribute('aria-label') ?? el.textContent?.trim()) === name,
  );
}
function field(name: string) {
  const label = Array.from(document.querySelectorAll('label')).find(
    (el) => el.textContent?.trim() === name,
  );
  return label ? document.getElementById(label.htmlFor) : null;
}
function blockers() {
  return Array.from(document.querySelectorAll('span')).filter(
    (el) => el.textContent === 'Blocks closure and UAT billing' && el.childElementCount === 0,
  );
}
async function textarea(name: string, value: string) {
  const el = field(name);
  if (!(el instanceof HTMLTextAreaElement)) throw new Error('Missing textarea');
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, value);
  await act(() => Promise.resolve(el.dispatchEvent(new Event('input', { bubbles: true }))));
}

describe('project UAT', () => {
  it('shows package and row blockers and an enabled waiver for an open critical observation', async () => {
    await show();
    expect(blockers()).toHaveLength(2);
    expect(button('Request Management waiver')?.disabled).toBe(false);
  });
  it('does not show blockers or waiver when only minor or fixed observations remain', async () => {
    await show({
      sessions: [
        {
          ...packageDto,
          observations: [
            { ...observation, severity: 'minor' },
            { ...observation, id: id(4), status: 'fixed' },
          ],
        },
      ],
    });
    expect(blockers()).toHaveLength(0);
    expect(button('Request Management waiver')).toBeUndefined();
  });
  it('requires a reason and a selected observation to request a waiver', async () => {
    await show();
    await click(button('Request Management waiver') ?? null);
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    expect(button('Request waiver')?.disabled).toBe(true);
    await textarea('Reason', 'Accepted operational risk');
    expect(button('Request waiver')?.disabled).toBe(false);
    await click(document.querySelector('[role="checkbox"]'));
    expect(button('Request waiver')?.disabled).toBe(true);
  });
  it('requires at least one titled test case to create a draft', async () => {
    await show({ sessions: [] });
    await click(button('Create UAT package') ?? null);
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    await fill(field('Package title'), 'Acceptance');
    expect(button('Create draft')?.disabled).toBe(true);
    await fill(field('Test case 1 title'), 'Valid purchase');
    expect(button('Create draft')?.disabled).toBe(false);
    await click(button('Add test case') ?? null);
    expect(button('Create draft')?.disabled).toBe(true);
    await click(button('Remove test case 2') ?? null);
    expect(button('Create draft')?.disabled).toBe(false);
  });
  it('hides resolve and waiver controls without their live grants', async () => {
    await show({ capabilities: { write: false, submit: false, waiver: false, upload: false } });
    expect(button('Mark fixed')).toBeUndefined();
    expect(button('Close observation')).toBeUndefined();
    expect(button('Request Management waiver')).toBeUndefined();
  });
});
