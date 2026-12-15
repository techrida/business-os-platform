// @vitest-environment jsdom
import { SaveReportLayoutLineSchema } from '@bos/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { fill, mountForm } from '@/test/form-interactions';

const mocks = vi.hoisted(() => ({ saveLayoutAction: vi.fn(), activateLayoutAction: vi.fn() }));
vi.mock('./actions', () => mocks);

import { LayoutEditor } from './layout-editor';

const CREATED = '2026-12-15T00:00:00.000Z';
const LAYOUT = {
  id: '11111111-1111-4111-8111-111111111111',
  kind: 'profit_and_loss' as const,
  name: 'P&L',
  layoutNo: 1,
  status: 'draft' as const,
  isExample: true,
  signoffId: null,
  version: 2,
  createdAt: CREATED,
  updatedAt: CREATED,
  lines: [
    {
      id: '22222222-2222-4222-8222-222222222222',
      lineNo: 1,
      label: 'Income',
      parentLineNo: null,
      kind: 'accounts' as const,
      selector: { types: ['income'] as const },
      sign: -1 as const,
    },
    {
      id: '33333333-3333-4333-8333-333333333333',
      lineNo: 2,
      label: 'Net profit',
      parentLineNo: null,
      kind: 'formula' as const,
      selector: { formula: 'L1' },
      sign: 1 as const,
    },
  ],
};

let mounted: Awaited<ReturnType<typeof mountForm>> | undefined;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  mocks.saveLayoutAction.mockResolvedValue({ status: 'idle', message: '' });
  mocks.activateLayoutAction.mockResolvedValue({ status: 'idle', message: '' });
});

afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  document.body.innerHTML = '';
  vi.clearAllMocks();
});

describe('LayoutEditor', () => {
  it('edits a line and serializes the lines in the save form', async () => {
    mounted = await mountForm(<LayoutEditor layout={LAYOUT} canEdit />);
    const label = mounted.container.querySelector<HTMLInputElement>(
      'input[aria-label="Line 1 label"]',
    );
    await fill(label ?? null, 'Operating income');
    const form = mounted.container.querySelector('form');
    expect(form).not.toBeNull();
    const raw = new FormData(form!).get('lines');
    expect(typeof raw).toBe('string');
    const parsed = SaveReportLayoutLineSchema.array().safeParse(JSON.parse(String(raw)));
    expect(parsed.success).toBe(true);
    if (!parsed.success) throw new Error('The saved lines are invalid.');
    expect(parsed.data[0]).toMatchObject({ lineNo: 1, label: 'Operating income' });
  });

  it('is read-only when the layout is active', async () => {
    mounted = await mountForm(<LayoutEditor layout={{ ...LAYOUT, status: 'active' }} canEdit />);
    expect(mounted.container.textContent).toContain(
      'Only a draft layout can be changed. Start a new layout from this one to change it.',
    );
    expect(
      mounted.container.querySelector<HTMLInputElement>('input[aria-label="Line 1 label"]')
        ?.disabled,
    ).toBe(true);
  });
});
