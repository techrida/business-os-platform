import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';
import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
const cache = vi.hoisted(() => ({ revalidatePath: vi.fn() }));
vi.mock('next/cache', () => cache);
const session = { accessToken: 't', orgKind: 'staff', roles: ['hr'] } as Session;
const bff = vi.hoisted(() => ({ requireStaffSession: vi.fn() }));
vi.mock('@/lib/bff', () => bff);
const perms = vi.hoisted(() => ({ held: new Set<string>() }));
vi.mock('@/lib/live-permissions', () => ({
  getPermissionCheck: () => Promise.resolve((p: string) => perms.held.has(p)),
}));
const api = vi.hoisted(() => ({
  createEmployeeDocumentType: vi.fn(),
  removeEmployeeDocument: vi.fn(),
  updateEmployeeDocument: vi.fn(),
  updateEmployeeDocumentType: vi.fn(),
}));
vi.mock('@/lib/api-employee-documents', () => api);

const {
  createDocumentTypeAction,
  removeDocumentAction,
  updateDocumentAction,
  updateDocumentTypeAction,
} = await import('./actions');
const { IDLE } = await import('@/app/(app)/settings/action-state');

const EMPLOYEE = '11111111-1111-4111-8111-111111111111';
const DOCUMENT = '22222222-2222-4222-8222-222222222222';
const TYPE = '33333333-3333-4333-8333-333333333333';

const form = (values: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
};

const typeForm = {
  name: 'Contract',
  defaultVisibility: 'shared_with_employee',
  tracksExpiry: 'on',
  retentionClass: 'employment_file',
};

const refusal = (status: number, code: string, message: string) =>
  new ApiError(status, `failed with ${status}`, {
    error: { code, message, correlationId: 'c1' },
  });

beforeEach(() => {
  vi.clearAllMocks();
  bff.requireStaffSession.mockResolvedValue(session);
  perms.held = new Set(['employee.document.write']);
});

describe('employee document actions', () => {
  it('refuses without the write grant and maps the type errors', async () => {
    perms.held = new Set();
    expect(await createDocumentTypeAction(IDLE, form(typeForm))).toEqual({
      status: 'error',
      message: 'Your roles do not include this change.',
    });
    expect(api.createEmployeeDocumentType).not.toHaveBeenCalled();

    perms.held = new Set(['employee.document.write']);
    api.createEmployeeDocumentType.mockRejectedValue(
      refusal(409, 'document_type_name_taken', 'An active document type already has this name'),
    );
    expect(await createDocumentTypeAction(IDLE, form(typeForm))).toEqual({
      status: 'error',
      message: 'An active document type already has this name.',
    });
    expect(api.createEmployeeDocumentType).toHaveBeenCalledWith(session, {
      name: 'Contract',
      defaultVisibility: 'shared_with_employee',
      tracksExpiry: true,
      retentionClass: 'employment_file',
    });
    expect(bff.requireStaffSession).toHaveBeenCalledWith('/people');

    api.removeEmployeeDocument.mockResolvedValue({ id: DOCUMENT });
    expect(
      await removeDocumentAction(
        IDLE,
        form({ employeeId: EMPLOYEE, docId: DOCUMENT, expectedVersion: '2' }),
      ),
    ).toEqual({ status: 'ok', message: 'Document removed.' });
    expect(api.removeEmployeeDocument).toHaveBeenCalledWith(session, EMPLOYEE, DOCUMENT, {
      expectedVersion: 2,
    });
    expect(bff.requireStaffSession).toHaveBeenCalledWith(`/people/${EMPLOYEE}?tab=documents`);
    expect(cache.revalidatePath).toHaveBeenCalledWith(`/people/${EMPLOYEE}`);
  });

  it('refuses a retired type and a malformed id before calling the API', async () => {
    api.updateEmployeeDocument.mockRejectedValue(
      refusal(409, 'document_type_retired', 'This document type is retired'),
    );
    expect(
      await updateDocumentAction(
        IDLE,
        form({
          employeeId: EMPLOYEE,
          docId: DOCUMENT,
          expectedVersion: '1',
          docTypeId: TYPE,
        }),
      ),
    ).toEqual({ status: 'error', message: 'This document type is retired. Choose another.' });

    expect(
      await updateDocumentAction(IDLE, form({ employeeId: 'not-a-uuid', docId: DOCUMENT })),
    ).toEqual({ status: 'error', message: 'Reload the page and try again.' });
    expect(bff.requireStaffSession).toHaveBeenCalledTimes(1);
  });

  // A field the form sent empty is not a field the form left out: the contract schemas refuse it, so Save cannot
  // report success for a blank name or an unknown enum, and an unknown status cannot fall through into a save.
  it('sends a submitted empty name, enum or status to the strict schema before the API', async () => {
    const CHECK = { status: 'error', message: 'Check the fields and try again.' };

    expect(
      await updateDocumentTypeAction(
        IDLE,
        form({
          id: TYPE,
          expectedVersion: '3',
          name: '   ',
          defaultVisibility: 'hr_only',
          retentionClass: 'employment_file',
        }),
      ),
    ).toEqual(CHECK);
    expect(api.updateEmployeeDocumentType).not.toHaveBeenCalled();

    expect(
      await updateDocumentTypeAction(
        IDLE,
        form({
          id: TYPE,
          expectedVersion: '3',
          name: 'Contract',
          defaultVisibility: 'everyone',
          retentionClass: 'employment_file',
        }),
      ),
    ).toEqual(CHECK);
    expect(api.updateEmployeeDocumentType).not.toHaveBeenCalled();

    expect(
      await updateDocumentTypeAction(
        IDLE,
        form({ id: TYPE, expectedVersion: '3', name: 'Contract', status: 'archived' }),
      ),
    ).toEqual(CHECK);
    expect(api.updateEmployeeDocumentType).not.toHaveBeenCalled();

    expect(
      await updateDocumentAction(
        IDLE,
        form({ employeeId: EMPLOYEE, docId: DOCUMENT, expectedVersion: '1', docTypeId: '' }),
      ),
    ).toEqual(CHECK);
    expect(api.updateEmployeeDocument).not.toHaveBeenCalled();

    expect(
      await updateDocumentAction(
        IDLE,
        form({
          employeeId: EMPLOYEE,
          docId: DOCUMENT,
          expectedVersion: '1',
          visibility: 'everybody',
        }),
      ),
    ).toEqual(CHECK);
    expect(api.updateEmployeeDocument).not.toHaveBeenCalled();
  });

  it('saves the edited type and retires it with a status-only body', async () => {
    api.updateEmployeeDocumentType.mockResolvedValue({ id: TYPE });

    expect(
      await updateDocumentTypeAction(
        IDLE,
        form({
          id: TYPE,
          expectedVersion: '3',
          name: ' Contract ',
          defaultVisibility: 'shared_with_employee',
          tracksExpiry: 'on',
          retentionClass: 'medical',
        }),
      ),
    ).toEqual({ status: 'ok', message: 'Type saved.' });
    expect(api.updateEmployeeDocumentType).toHaveBeenCalledWith(session, TYPE, {
      expectedVersion: 3,
      type: {
        name: 'Contract',
        defaultVisibility: 'shared_with_employee',
        tracksExpiry: true,
        retentionClass: 'medical',
      },
    });
    expect(cache.revalidatePath).toHaveBeenCalledWith('/people', 'layout');

    // Retire submits the one field it means to change, even though the row form carries the editable fields.
    expect(
      await updateDocumentTypeAction(
        IDLE,
        form({
          id: TYPE,
          expectedVersion: '4',
          status: 'retired',
          name: 'Ignored',
          defaultVisibility: 'hr_only',
          tracksExpiry: 'on',
          retentionClass: 'identity',
        }),
      ),
    ).toEqual({ status: 'ok', message: 'Type saved.' });
    expect(api.updateEmployeeDocumentType).toHaveBeenLastCalledWith(session, TYPE, {
      expectedVersion: 4,
      type: { status: 'retired' },
    });
  });
});
