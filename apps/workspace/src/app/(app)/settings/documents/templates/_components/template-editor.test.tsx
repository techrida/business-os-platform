// @vitest-environment jsdom
import type { DocumentTemplateDto, MergeField } from '@bos/contracts';
import {
  DEFAULT_QUOTATION_TEMPLATE_BLOCKS,
  DEFAULT_TEMPLATE_SIGNATURE_BLOCK,
} from '@bos/contracts';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { choose, click, fill, mountForm } from '@/test/form-interactions';

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
const actions = vi.hoisted(() => ({
  createTemplateAction: vi.fn(),
  saveTemplateAction: vi.fn(),
  templateStepAction: vi.fn(),
  discardTemplateAction: vi.fn(),
}));
vi.mock('../actions', () => actions);

const { TemplateEditor } = await import('./template-editor');
type Props = Parameters<typeof TemplateEditor>[0];

const fields: MergeField[] = [
  { key: 'customer.legal_name', label: 'Customer legal name', sample: 'Himal Traders Pvt. Ltd.' },
  { key: 'quotation.number', label: 'Quotation number', sample: 'QT-2026-0001' },
];
const initial: Props['initial'] = {
  name: '',
  layout: 'banded',
  blocks: [...DEFAULT_QUOTATION_TEMPLATE_BLOCKS],
  signatureBlock: DEFAULT_TEMPLATE_SIGNATURE_BLOCK,
  contractType: null,
  copiedFromId: null,
};
const dto = (over: Partial<DocumentTemplateDto> = {}): DocumentTemplateDto => ({
  id: '11111111-1111-4111-8111-111111111111',
  documentType: 'quotation',
  contractType: null,
  name: 'Standard quotation',
  status: 'draft',
  layout: 'banded',
  blocks: [...DEFAULT_QUOTATION_TEMPLATE_BLOCKS],
  signatureBlock: DEFAULT_TEMPLATE_SIGNATURE_BLOCK,
  isDefault: false,
  copiedFromId: null,
  publishedAt: null,
  publishedByName: null,
  retiredAt: null,
  wordingConfirmedAt: null,
  wordingConfirmedByName: null,
  version: 1,
  updatedAt: '2026-12-01T00:00:00.000Z',
  ...over,
});
const fromDto = (t: DocumentTemplateDto): Props['initial'] => ({
  name: t.name,
  layout: t.layout,
  blocks: t.blocks,
  signatureBlock: t.signatureBlock,
  contractType: t.contractType,
  copiedFromId: t.copiedFromId,
});

let mounted: Awaited<ReturnType<typeof mountForm>> | null = null;
async function mount(props: Partial<Props> = {}) {
  mounted = await mountForm(
    <>
      <a href="/settings">Settings</a>
      <TemplateEditor
        mode="create"
        documentType="quotation"
        initial={initial}
        fields={fields}
        template={null}
        canConfirmWording={false}
        {...props}
      />
    </>,
  );
  return mounted.container;
}
async function mountEdit(template: DocumentTemplateDto, canConfirmWording = false) {
  return mount({ mode: 'edit', initial: fromDto(template), template, canConfirmWording });
}

beforeEach(() => vi.clearAllMocks());
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  document.body.innerHTML = '';
});

const buttonNamed = (label: string, root: ParentNode = document) =>
  [...root.querySelectorAll('button')].find(
    (b) => b.textContent?.trim() === label || b.getAttribute('aria-label') === label,
  ) ?? null;
const legends = () =>
  [...document.querySelectorAll('ol[aria-label="Blocks"] > li legend')].map((l) => l.textContent);
const blockItem = (key: string) =>
  document.querySelector<HTMLLIElement>(`ol[aria-label="Blocks"] > li[data-key="${key}"]`);
const bodyOf = (key: string) => blockItem(key)?.querySelector('textarea') ?? null;
const dialogNamed = (title: string) =>
  [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].find((d) =>
    d.textContent?.includes(title),
  ) ?? null;

async function typeBody(area: HTMLTextAreaElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, value);
  await act(() => {
    area.dispatchEvent(new Event('input', { bubbles: true }));
    return Promise.resolve();
  });
  area.setSelectionRange(value.length, value.length);
  await act(() => {
    area.dispatchEvent(new Event('select', { bubbles: true }));
    return Promise.resolve();
  });
}

it('Insert field puts the token at the caret', async () => {
  await mount();
  await typeBody(bodyOf('scope')!, 'Dear ');
  await click(buttonNamed('Insert field', blockItem('scope')!));
  const dialog = dialogNamed('Insert field');
  expect(dialog).not.toBeNull();
  const option = [...dialog!.querySelectorAll('button')].find((b) =>
    b.textContent?.startsWith('Customer legal name'),
  );
  await click(option ?? null);
  expect(bodyOf('scope')?.value).toBe('Dear {{customer.legal_name}}');
  expect(dialogNamed('Insert field')).toBeNull();
});

it('Move down and Move up reorder blocks', async () => {
  await mount();
  const before = legends();
  expect(before.indexOf('Scope')).toBeLessThan(before.indexOf('Assumptions'));
  await click(buttonNamed('Move Scope down'));
  const moved = legends();
  expect(moved.indexOf('Assumptions')).toBeLessThan(moved.indexOf('Scope'));
  await click(buttonNamed('Move Scope up'));
  expect(legends()).toEqual(before);
});

it('leaving with unsaved changes asks first', async () => {
  const template = dto();
  await mountEdit(template);
  await fill(document.querySelector('input[name="name"]'), 'Renamed template');
  const link = document.querySelector<HTMLAnchorElement>('a[href="/settings"]')!;
  await click(link);
  expect(dialogNamed('Leave without saving?')).not.toBeNull();
  expect(router.push).not.toHaveBeenCalled();
  await click(buttonNamed('Keep editing'));
  expect(dialogNamed('Leave without saving?')).toBeNull();

  actions.saveTemplateAction.mockResolvedValue({
    ok: true,
    template: { ...template, name: 'Renamed template', version: 2 },
  });
  await click(buttonNamed('Save draft'));
  expect(actions.saveTemplateAction).toHaveBeenCalledWith(
    template.id,
    1,
    expect.objectContaining({ name: 'Renamed template' }),
  );
  let prevented: boolean | null = null;
  const watch = (e: MouseEvent) => {
    prevented = e.defaultPrevented;
    e.preventDefault();
  };
  document.addEventListener('click', watch);
  await click(link);
  document.removeEventListener('click', watch);
  expect(prevented).toBe(false);
  expect(dialogNamed('Leave without saving?')).toBeNull();
});

it('shows draft wording and asks for confirmation before allowing a contract template to be signed', async () => {
  const template = dto({
    documentType: 'contract',
    contractType: 'fixed_price',
    status: 'published',
    wordingConfirmedAt: null,
  });
  await mountEdit(template, false);
  expect(document.body.textContent).toContain('Draft wording');
  expect(buttonNamed('Confirm wording')).toBeNull();
  await mounted?.unmount();
  mounted = null;

  await mountEdit(template, true);
  await click(buttonNamed('Confirm wording'));
  const dialog = dialogNamed('Confirm the wording of this template?');
  expect(dialog).not.toBeNull();
  actions.templateStepAction.mockResolvedValue({
    ok: true,
    template: { ...template, wordingConfirmedAt: '2026-12-14T00:00:00.000Z', version: 2 },
  });
  await click(buttonNamed('Confirm wording', dialog!));
  expect(actions.templateStepAction).toHaveBeenCalledWith(template.id, 1, 'confirm-wording');
  expect(document.body.textContent).toContain('Wording confirmed.');
});

it('quotation blocks follow the fixed rules', async () => {
  await mount({ initial: { ...initial, blocks: initial.blocks.filter((b) => b.key !== 'intro') } });
  for (const [key, note] of [
    ['line_table', 'Prints the line items. Its place is fixed.'],
    ['totals', 'Prints the totals. Its place is fixed.'],
    ['signature', 'Prints a customer acceptance box with the label below.'],
  ] as const) {
    const item = blockItem(key)!;
    expect(item.textContent).toContain(note);
    expect(item.querySelector('textarea')).toBeNull();
    expect(buttonNamed('Remove block', item)).toBeNull();
  }
  expect(buttonNamed('Remove block', blockItem('scope')!)).not.toBeNull();
  await click(
    document
      .querySelector('input[type="hidden"][name="blockToAdd"]')
      ?.parentElement?.querySelector('button') ?? null,
  );
  const options = [...document.querySelectorAll('[role="option"]')].map((o) =>
    o.textContent?.trim(),
  );
  expect(options).toEqual(['Introduction']);
  await act(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    return Promise.resolve();
  });
  await choose(document.body, 'blockToAdd', 'Introduction');
  await click(buttonNamed('Add block'));
  expect(legends().at(-1)).toBe('Introduction');
  expect(document.querySelector('input[type="hidden"][name="blockToAdd"]')).toBeNull();
});

it('an unknown field from the server is shown on its block', async () => {
  const template = dto({
    blocks: DEFAULT_QUOTATION_TEMPLATE_BLOCKS.map((b) =>
      b.key === 'scope' ? { ...b, body: 'Billed to {{customer.cost}}' } : b,
    ),
  });
  await mountEdit(template);
  await fill(document.querySelector('input[name="name"]'), 'Edited');
  actions.saveTemplateAction.mockResolvedValue({
    ok: false,
    message: 'These fields do not exist: {{customer.cost}}.',
    fields: ['customer.cost'],
  });
  await click(buttonNamed('Save draft'));
  expect(document.body.textContent).toContain('These fields do not exist: {{customer.cost}}.');
  expect(blockItem('scope')?.textContent).toContain('Unknown field: {{customer.cost}}');
  expect(blockItem('assumptions')?.textContent).not.toContain('Unknown field');
});

it('buttons follow the status', async () => {
  const shown = () =>
    ['Save draft', 'Publish', 'Discard draft', 'Preview', 'Set as default', 'Retire'].filter(
      (label) => buttonNamed(label) !== null,
    );

  await mountEdit(dto());
  expect(shown()).toEqual(['Save draft', 'Publish', 'Discard draft', 'Preview']);
  await mounted!.unmount();

  await mountEdit(dto({ status: 'published', version: 2 }));
  expect(shown()).toEqual(['Preview', 'Set as default', 'Retire']);
  expect(document.querySelector<HTMLInputElement>('input[name="name"]')?.disabled).toBe(true);
  expect(bodyOf('scope')?.disabled).toBe(true);
  expect(document.body.textContent).toContain(
    'Published templates cannot be changed. Start a new template to change the wording.',
  );
  await mounted!.unmount();

  await mountEdit(dto({ status: 'published', isDefault: true, version: 3 }));
  expect(shown()).toEqual(['Preview']);
});

it('Reload after a stale save shows the newer version from the server', async () => {
  const template = dto();
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const render = (t: DocumentTemplateDto) =>
    act(() =>
      Promise.resolve(
        root.render(
          <TemplateEditor
            mode="edit"
            documentType="quotation"
            initial={fromDto(t)}
            fields={fields}
            template={t}
            canConfirmWording={false}
          />,
        ),
      ),
    );
  await render(template);
  await fill(document.querySelector('input[name="name"]'), 'My edit');
  actions.saveTemplateAction.mockResolvedValue({
    ok: false,
    message: 'Someone else changed this template. Reload to see their changes.',
    stale: true,
  });
  await click(buttonNamed('Save draft'));
  await click(buttonNamed('Reload'));
  expect(router.refresh).toHaveBeenCalled();

  await render({ ...template, name: 'Their edit', version: 2 });
  expect(document.querySelector<HTMLInputElement>('input[name="name"]')?.value).toBe('Their edit');
  expect(document.body.textContent).not.toContain('Someone else changed this template.');
  await act(() => Promise.resolve(root.unmount()));
});
