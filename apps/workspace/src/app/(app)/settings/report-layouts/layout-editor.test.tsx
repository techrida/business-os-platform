// @vitest-environment jsdom
import { SaveReportLayoutLineSchema, type ReportLayoutDetailDto } from '@bos/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { fill, mountForm } from '@/test/form-interactions';

const mocks = vi.hoisted(() => ({ saveLayoutAction: vi.fn(), activateLayoutAction: vi.fn() }));
vi.mock('./actions', () => mocks);

import { LayoutEditor } from './layout-editor';

const CREATED = '2026-12-15T00:00:00.000Z';
const LAYOUT: ReportLayoutDetailDto = {
  id: '11111111-1111-4111-8111-111111111111',
  kind: 'profit_and_loss',
  name: 'P&L',
  layoutNo: 1,
  status: 'draft',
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
      kind: 'accounts',
      selector: { types: ['income'] },
      sign: -1,
    },
    {
      id: '33333333-3333-4333-8333-333333333333',
      lineNo: 2,
      label: 'Net profit',
      parentLineNo: null,
      kind: 'formula',
      selector: { formula: 'L1' },
      sign: 1,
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
    if (typeof raw !== 'string') throw new Error('The saved lines field is missing.');
    const parsed = SaveReportLayoutLineSchema.array().safeParse(JSON.parse(raw));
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
