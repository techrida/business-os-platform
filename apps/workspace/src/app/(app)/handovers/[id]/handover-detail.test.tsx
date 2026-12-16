// @vitest-environment jsdom
import { act } from 'react';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import {
  HANDOVER_CHECKLIST_ITEMS,
  type HandoverDto,
  type SalesOrderDetail,
} from '@bos/contracts';
import { click, mountForm, settle } from '@/test/form-interactions';
import { HandoverDetail } from './handover-detail';

const id = '11111111-1111-4111-8111-111111111111';
const projectId = '22222222-2222-4222-8222-222222222222';
const documentId = '33333333-3333-4333-8333-333333333333';
const record: HandoverDto = {
  id,
  salesOrderId: id,
  quotationId: null,
  customerPartyId: id,
  status: 'submitted',
  checklist: HANDOVER_CHECKLIST_ITEMS.map((item) => ({
    item,
    content: 'Complete',
    documentIds: item === 'commercial_terms' ? [documentId] : [],
  })),
  proposedProjectManagerUserId: id,
  submittedAt: '2026-12-01T00:00:00Z',
  submittedByUserId: id,
  decidedAt: null,
  decidedByUserId: null,
  returnReason: null,
  returnCount: 0,
  projectId: null,
  version: 3,
};
const fetchMock = vi.fn<typeof fetch>();
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

const mount = (
  handover = record,
  isProposedPm = true,
  contract?: SalesOrderDetail['contract'],
) =>
  mountForm(
    <HandoverDetail
      handover={handover}
      contract={contract}
      orderReference="SO-001"
      people={[{ id, name: 'Mina', role: 'Project Manager' }]}
      files={[
        {
          documentId,
          versionId: id,
          filename: 'Contract.pdf',
          sizeBytes: 100,
          mimeType: 'application/pdf',
          status: 'clean',
        },
      ]}
      availableEvidence={[]}
      canWrite
      canUploadEvidence
      canSubmit
      canDecide
      isProposedPm={isProposedPm}
      canReassign
    />,
  );
function button(label: string, root: ParentNode = document) {
  return Array.from(root.querySelectorAll('button')).find((el) => el.textContent === label) ?? null;
}
async function reason(value: string) {
  const textarea = document.querySelector('[role="dialog"] textarea')!;
  await act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
      textarea,
      value,
    );
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    return Promise.resolve();
  });
}
it('shows the order contract when present', async () => {
  const contract = {
    id: '44444444-4444-4444-8444-444444444444',
    number: 'CON-2083-0004',
    status: 'active' as const,
  };
  const linked = await mount(record, true, contract);
  try {
    expect(
      Array.from(linked.container.querySelectorAll('h2')).some((heading) =>
        heading.textContent?.includes('Contract'),
      ),
    ).toBe(true);
    expect(
      linked.container.querySelector(`a[href="/contracts/${contract.id}"]`)?.textContent,
    ).toBe(contract.number);
  } finally {
    await linked.unmount();
  }

  const unlinked = await mount();
  try {
    expect(
      Array.from(unlinked.container.querySelectorAll('h2')).some((heading) =>
        heading.textContent?.includes('Contract'),
      ),
    ).toBe(false);
  } finally {
    await unlinked.unmount();
  }
});
it('requires a nonblank return reason and sends the decision with an idempotency key', async () => {
  const mounted = await mount();
  try {
    await click(button('Return Handover'));
    await click(button('Return handover', document.querySelector('[role="dialog"]')!));
    expect(document.body.textContent).toContain('Enter a reason.');
    await reason('   ');
    await click(button('Return handover', document.querySelector('[role="dialog"]')!));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('Enter a reason.');
    await reason('Clarify payment terms');
    fetchMock.mockResolvedValueOnce(
      Response.json({
        ...record,
        status: 'returned',
        returnReason: 'Clarify payment terms',
        version: 4,
      }),
    );
    await click(button('Return handover', document.querySelector('[role="dialog"]')!));
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith('/api/handovers/' + id + '/decision', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': expect.stringMatching(/^[a-z0-9-]{36}$/i) as unknown,
      },
      body: JSON.stringify({
        decision: 'return',
        expectedVersion: 3,
        reason: 'Clarify payment terms',
      }),
    });
  } finally {
    await mounted.unmount();
  }
});
it('hides decisions from staff who are not the proposed PM', async () => {
  const mounted = await mount(record, false);
  try {
    expect(button('Accept Handover')).toBeNull();
    expect(button('Return Handover')).toBeNull();
  } finally {
    await mounted.unmount();
  }
});
it('reuses the decision key for a retry and renews it after closing', async () => {
  const mounted = await mount();
  try {
    fetchMock.mockImplementation(() =>
      Promise.resolve(Response.json({ error: { message: 'Try again' } }, { status: 503 })),
    );
    await click(button('Accept Handover'));
    const confirm = () => button('Accept handover', document.querySelector('[role="dialog"]')!);
    await click(confirm());
    await click(confirm());
    const key = (index: number) =>
      new Headers(fetchMock.mock.calls[index]?.[1]?.headers).get('Idempotency-Key');
    expect(key(0)).toBeTruthy();
    expect(key(1)).toBe(key(0));
    await click(button('Cancel', document.querySelector('[role="dialog"]')!));
    await click(button('Accept Handover'));
    await click(confirm());
    expect(key(2)).toBeTruthy();
    expect(key(2)).not.toBe(key(0));
  } finally {
    await mounted.unmount();
  }
});
it('freezes evidence during review and links the accepted draft project', async () => {
  const mounted = await mount();
  try {
    expect(mounted.container.querySelector('input[type="file"]')).toBeNull();
    expect(button('Remove')).toBeNull();
    expect(mounted.container.textContent).not.toContain('Upload commercial evidence');
    expect(mounted.container.textContent).toContain('Contract.pdf');
    expect(button('View')).not.toBeNull();
    await click(button('Accept Handover'));
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockResolvedValueOnce(
      Response.json({ ...record, status: 'accepted', projectId, version: 4 }),
    );
    await click(button('Accept handover', document.querySelector('[role="dialog"]')!));
    expect(
      mounted.container.querySelector('a[href="/projects/' + projectId + '"]')?.textContent,
    ).toBe('View draft project');
  } finally {
    await mounted.unmount();
  }
});
it('disables submission when required checklist content is missing and explains why', async () => {
  const mounted = await mount({
    ...record,
    status: 'draft',
    checklist: record.checklist.filter((entry) => entry.item !== 'scope'),
  });
  try {
    const submit = button('Submit for PM Review')!;
    expect(submit.disabled).toBe(true);
    await click(submit);
    expect(fetchMock).not.toHaveBeenCalled();
    // A tooltip opens on focus only after a focus-moving key (a click or a closing dialog does not open it).
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    await act(() => Promise.resolve(submit.parentElement!.focus()));
    expect(document.body.textContent).toContain('Complete every checklist item before submitting.');
  } finally {
    await mounted.unmount();
  }
});

it('saves the checklist before submission and uses the returned version', async () => {
  const draft: HandoverDto = { ...record, status: 'draft', version: 1 };
  const mounted = await mount(draft);
  try {
    const scope = [...mounted.container.querySelectorAll('textarea')][0]!;
    await act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
        scope,
        'Updated scope',
      );
      scope.dispatchEvent(new Event('input', { bubbles: true }));
      return Promise.resolve();
    });
    expect(button('Submit for PM Review')?.disabled).toBe(true);
    const saved = {
      ...draft,
      checklist: draft.checklist.map((entry) =>
        entry.item === 'scope' ? { ...entry, content: 'Updated scope' } : entry,
      ),
      version: 2,
    };
    fetchMock.mockResolvedValueOnce(Response.json(saved));
    await click(button('Save Draft'));
    expect(fetchMock).toHaveBeenCalledWith('/api/handovers/' + id, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        expectedVersion: 1,
        checklist: saved.checklist,
        proposedProjectManagerUserId: id,
      }),
    });
    expect(button('Submit for PM Review')?.disabled).toBe(false);
    fetchMock.mockResolvedValueOnce(Response.json({ ...saved, status: 'submitted', version: 3 }));
    await click(button('Submit for PM Review'));
    expect(fetchMock).toHaveBeenLastCalledWith('/api/handovers/' + id + '/submit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expectedVersion: 2 }),
    });
    expect(mounted.container.querySelector('textarea')).toBeNull();
    expect(mounted.container.querySelector('input[type="file"]')).toBeNull();
  } finally {
    await mounted.unmount();
  }
});

it('puts Save Draft and Submit for PM Review in the page header, above the checklist', async () => {
  const draft: HandoverDto = { ...record, status: 'draft', version: 1 };
  const mounted = await mount(draft);
  try {
    const header = document.querySelector('h1')!.parentElement!.parentElement!.parentElement!;
    const checklist = [...document.querySelectorAll('h2')].find(
      (h) => h.textContent?.trim() === 'Handover checklist',
    )!;
    const all = (label: string) =>
      [...document.querySelectorAll('button')].filter((el) => el.textContent === label);
    for (const label of ['Save Draft', 'Submit for PM Review']) {
      expect(all(label)).toHaveLength(1);
      expect(header.contains(all(label)[0]!)).toBe(true);
      expect(
        all(label)[0]!.compareDocumentPosition(checklist) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
    // The header button still submits the checklist form, through the same save handler.
    fetchMock.mockResolvedValueOnce(Response.json({ ...draft, version: 2 }));
    await click(button('Save Draft'));
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/handovers/' + id,
      expect.objectContaining({ method: 'PUT' }),
    );
  } finally {
    await mounted.unmount();
  }
});

it('shows neither Save Draft nor Submit for PM Review once the handover is under review', async () => {
  const mounted = await mount();
  try {
    expect(button('Save Draft')).toBeNull();
    expect(button('Submit for PM Review')).toBeNull();
  } finally {
    await mounted.unmount();
  }
});

it('Reassign PM shows a missing manager under its own field and a missing reason under Reason', async () => {
  const mounted = await mount();
  try {
    await click(button('Reassign PM', mounted.container));
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    await click(button('Reassign PM', dialog));
    await settle();
    const picker = dialog.querySelector<HTMLInputElement>('[role="combobox"]')!;
    const textarea = dialog.querySelector('textarea')!;
    const description = (control: HTMLElement) =>
      control
        .getAttribute('aria-describedby')
        ?.split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent)
        .join(' ');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(
      [...dialog.querySelectorAll('label')].some(
        (label) => label.textContent === 'New Project Manager',
      ),
    ).toBe(true);
    expect(description(picker)).toContain('Choose a Project Manager.');
    expect(description(textarea)).toContain('Enter a reason.');
    expect(description(textarea)).not.toContain('Project Manager');
    expect(picker.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(picker);
    await reason('Moving teams');
    await click(button('Reassign PM', dialog));
    await settle();
    expect(description(textarea)).not.toContain('Enter a reason.');
    expect(description(picker)).toContain('Choose a Project Manager.');
    expect(fetchMock).not.toHaveBeenCalled();
  } finally {
    await mounted.unmount();
  }
});

it.each([
  ['Return Handover', 'Return handover'],
  ['Reassign PM', 'Reassign PM'],
  ['Accept Handover', 'Accept handover'],
])(
  'shows a failed %s request in a form alert rather than blaming Reason',
  async (open, confirm) => {
    const mounted = await mount();
    try {
      fetchMock.mockResolvedValueOnce(
        Response.json({ error: { message: 'Try again' } }, { status: 503 }),
      );
      await click(button(open, mounted.container));
      const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
      if (confirm !== 'Accept handover') await reason('Moving teams');
      if (confirm === 'Reassign PM') {
        await click(dialog.querySelector('[role="combobox"]'));
        await click(
          [...dialog.querySelectorAll('[role="option"]')].find((option) =>
            option.textContent?.includes('Mina'),
          ) ?? null,
        );
      }
      await click(button(confirm, dialog));
      await settle();
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(dialog.querySelector('[role="alert"]')?.textContent).toContain('Try again');
      const textarea = dialog.querySelector('textarea');
      if (textarea) {
        const messageId = textarea.getAttribute('aria-describedby')!;
        expect(document.getElementById(messageId)?.textContent).not.toContain('Try again');
        expect(textarea.getAttribute('aria-invalid')).toBeNull();
      }
    } finally {
      await mounted.unmount();
    }
  },
);
