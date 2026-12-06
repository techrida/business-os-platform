// @vitest-environment jsdom
import { PerformanceTemplateSpecSchema } from '@bos/contracts';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { click, mountForm } from '@/test/form-interactions';

vi.mock('server-only', () => ({}));
vi.mock('@/app/(app)/settings/people/performance-templates/actions', () => ({
  createTemplateAction: vi.fn(),
  saveVersionAction: vi.fn(),
  publishVersionAction: vi.fn(),
}));
vi.mock('@/app/(app)/performance/cycles/actions', () => ({
  createCycleAction: vi.fn(),
  updateCycleAction: vi.fn(),
  addParticipantAction: vi.fn(),
  addEveryoneAction: vi.fn(),
  removeParticipantAction: vi.fn(),
  moveCycleAction: vi.fn(),
}));

const { DEFAULT_TEMPLATE_SPEC, TemplateEditor, nextSpecId } = await import('./template-editor');
const { CycleForm } = await import('./cycle-form');

let mounted: Awaited<ReturnType<typeof mountForm>> | undefined;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  document.body.innerHTML = '';
});

const buttons = (root: HTMLElement, text: string) =>
  [...root.querySelectorAll('button')].filter((b) => b.textContent?.trim() === text);
const labels = (root: HTMLElement) =>
  [...root.querySelectorAll('label')].map((l) => l.textContent?.trim() ?? '');

it('G1 the template editor adds sections and questions with valid ids and serialises the spec', async () => {
  mounted = await mountForm(<TemplateEditor initial={DEFAULT_TEMPLATE_SPEC} name="spec" />);
  const root = mounted.container;
  await click(buttons(root, 'Add section')[0] ?? null);
  await click(buttons(root, 'Add question').at(-1) ?? null);

  const hidden = root.querySelector<HTMLInputElement>('input[type="hidden"][name="spec"]');
  const spec = PerformanceTemplateSpecSchema.parse(JSON.parse(hidden?.value ?? ''));
  expect(spec.sections.map((s) => s.id)).toEqual(['s1', 's2']);
  expect(spec.sections[0]?.questions.map((q) => q.id)).toEqual(['q1', 'q2']);
  expect(spec.sections[1]?.questions.map((q) => q.id)).toEqual(['q3']);
  expect(spec.ratingScale).toEqual(DEFAULT_TEMPLATE_SPEC.ratingScale);
  expect(nextSpecId('q', new Set(['q1', 'q3']))).toBe('q2');
});

it('G2 a published version is shown read only', async () => {
  mounted = await mountForm(
    <TemplateEditor initial={DEFAULT_TEMPLATE_SPEC} name="spec" readOnly />,
  );
  const controls = [
    ...mounted.container.querySelectorAll<HTMLElement>(
      'input:not([type="hidden"]), select, textarea, button',
    ),
  ];
  expect(controls.length).toBeGreaterThan(0);
  for (const control of controls) {
    expect([control.outerHTML.slice(0, 80), control.matches(':disabled')]).toEqual([
      control.outerHTML.slice(0, 80),
      true,
    ]);
  }
  const hidden = mounted.container.querySelector<HTMLInputElement>('input[name="spec"]');
  expect(hidden?.closest('fieldset')).toBeNull();
});

it('G3 the cycle form needs a published version', async () => {
  mounted = await mountForm(<CycleForm versions={[]} />);
  expect(mounted.container.textContent).toContain('No published template');
  expect(mounted.container.querySelector('form')).toBeNull();
  await mounted.unmount();

  mounted = await mountForm(
    <CycleForm versions={[{ id: 'v1', label: 'Annual review · version 1' }]} />,
  );
  const shown = labels(mounted.container);
  for (const label of [
    'Name',
    'Period start',
    'Period end',
    'Template version',
    'Self-review due',
    'Manager review due',
    'Release on',
  ]) {
    expect(shown).toContain(label);
  }
  expect(buttons(mounted.container, 'Save')).toHaveLength(1);
  expect(mounted.container.textContent).not.toContain('No published template');
});
