// @vitest-environment jsdom
import {
  ATTENDANCE_IMPORT_MAX_BYTES,
  type AttendanceDeviceDto,
  type AttendanceDeviceUserDto,
  type AttendanceImportBatchDetailDto,
  type AttendanceImportErrorDto,
  type UnmappedDeviceUserDto,
} from '@bos/contracts';
import { act, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { EmployeeOption } from '@/components/ui/employee-picker';
import { click, mountForm, submit } from '@/test/form-interactions';

vi.mock('@/app/(app)/attendance/imports/actions', () => ({
  commitImportAction: vi.fn(),
  discardImportAction: vi.fn(),
  handleImportErrorAction: vi.fn(),
}));
vi.mock('@/app/(app)/settings/people/attendance/actions', () => ({
  createMappingAction: vi.fn(),
  updateMappingAction: vi.fn(),
  saveCheckinPolicyAction: vi.fn((_previous: unknown, formData: FormData) => {
    const expectedVersion = formData.get('expectedVersion');
    return Promise.resolve({
      status: 'error',
      message: 'The policy save was refused.',
      fields: {
        expectedVersion: typeof expectedVersion === 'string' ? expectedVersion : '',
        photoRequired: formData.get('photoRequired') === 'on' ? 'on' : '',
        locationRequired: formData.get('locationRequired') === 'on' ? 'on' : '',
      },
    });
  }),
  saveConsentTextAction: vi.fn(),
}));

const { ImportUpload } = await import('./import-upload');
const { ImportPreview } = await import('./import-preview');
const { ImportErrorQueue } = await import('./import-error-queue');
const { DeviceUserMapping } = await import('./device-user-mapping');
const { CheckinPolicyCard, ConsentTextCard } = await import('./checkin-settings-cards');
const { saveCheckinPolicyAction, saveConsentTextAction } =
  await import('@/app/(app)/settings/people/attendance/actions');

let mounted: Awaited<ReturnType<typeof mountForm>>;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.spyOn(HTMLFormElement.prototype, 'requestSubmit').mockImplementation(() => undefined);
});
afterEach(async () => {
  await mounted?.unmount();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

const device: AttendanceDeviceDto = {
  id: '00000000-0000-4000-8000-0000000000d1',
  name: 'Front door',
  serialNo: 'SN-1',
  model: null,
  location: null,
  transport: 'file_import',
  status: 'active',
  lastImportAt: null,
  lastSeenAt: null,
  createdBy: '00000000-0000-4000-8000-0000000000a1',
  version: 1,
  createdAt: '2026-12-07T06:00:00.000Z',
  updatedAt: '2026-12-07T06:00:00.000Z',
};

/** jsdom's file input needs a FileList: length, item() and indexes, as a browser's own has. */
function fileList(files: File[]): FileList {
  return {
    ...Object.fromEntries(files.map((file, index) => [index, file] as const)),
    length: files.length,
    item: (index: number) => files[index] ?? null,
  } as unknown as FileList;
}

const fileInput = () => mounted.container.querySelector<HTMLInputElement>('input[type="file"]');

async function chooseFile(file: File) {
  const input = fileInput();
  if (input === null) throw new Error('Missing file input');
  // jsdom cannot build a FileList and its `files` setter refuses a plain value, so shadow the
  // accessor with an own property, writable so the drop handler's later assignment can replace it.
  Object.defineProperty(input, 'files', {
    configurable: true,
    writable: true,
    value: fileList([file]),
  });
  await act(() => Promise.resolve(input.dispatchEvent(new Event('change', { bubbles: true }))));
}

async function drop(file: File) {
  const zone = mounted.container.querySelector('[role="group"]');
  const input = fileInput();
  if (zone === null || input === null) throw new Error('Missing drop area');
  // The handler assigns `input.files`, so it meets the same jsdom setter: give it the own writable
  // property first, or the assignment is refused and the form never submits.
  Object.defineProperty(input, 'files', {
    configurable: true,
    writable: true,
    value: fileList([]),
  });
  const event = new Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'dataTransfer', { value: { files: fileList([file]) } });
  await act(() => Promise.resolve(zone.dispatchEvent(event)));
}

/** A button by its visible word or its aria-label, wherever the dialog portal put it. */
const buttonNamed = (name: string) =>
  Array.from(document.querySelectorAll('button')).find(
    (button) => button.textContent?.trim() === name || button.getAttribute('aria-label') === name,
  );

describe('ImportUpload', () => {
  it('choosing a file submits the form at once, once, with the device and format still posted', async () => {
    mounted = await mountForm(<ImportUpload devices={[device]} />);
    expect(HTMLFormElement.prototype.requestSubmit).not.toHaveBeenCalled();

    await chooseFile(new File(['101\t2026-12-04 09:00:00\t1\t0\n'], 'attlog.dat'));

    expect(HTMLFormElement.prototype.requestSubmit).toHaveBeenCalledTimes(1);
    // The pending state is announced, and no submit button joins the hydrated form: the only one is
    // the no-JavaScript fallback. Both fields stay enabled, so the multipart body still carries them.
    expect(mounted.container.querySelector('[role="status"]')?.textContent).toBe('Uploading…');
    const deviceField = mounted.container.querySelector<HTMLInputElement>('input[name="deviceId"]');
    const formatField = mounted.container.querySelector<HTMLInputElement>('input[name="format"]');
    expect([deviceField?.value, deviceField?.disabled]).toEqual([device.id, false]);
    expect([formatField?.value, formatField?.disabled]).toEqual(['zk_attlog', false]);
    const liveSubmit = Array.from(
      mounted.container.querySelectorAll('form button[type="submit"]'),
    ).filter((button) => button.closest('noscript') === null);
    expect(liveSubmit).toEqual([]);
  });

  it('does not start a second upload while the first is pending', async () => {
    mounted = await mountForm(<ImportUpload devices={[device]} />);
    await chooseFile(new File(['a'], 'one.dat'));
    await chooseFile(new File(['b'], 'two.dat'));

    expect(HTMLFormElement.prototype.requestSubmit).toHaveBeenCalledTimes(1);
  });

  it('a dropped file uploads without a second click and lands in the file input', async () => {
    mounted = await mountForm(<ImportUpload devices={[device]} />);
    const dropped = new File(['101\t2026-12-04 09:00:00\t1\t0\n'], 'dropped.dat');
    await drop(dropped);

    expect(HTMLFormElement.prototype.requestSubmit).toHaveBeenCalledTimes(1);
    expect(fileInput()?.files?.[0]?.name).toBe('dropped.dat');
  });

  it('refuses a file above 2 MB and then uploads the next good choice, with no second click', async () => {
    mounted = await mountForm(<ImportUpload devices={[device]} />);
    await chooseFile(new File([new Uint8Array(ATTENDANCE_IMPORT_MAX_BYTES + 1)], 'big.dat'));

    expect(HTMLFormElement.prototype.requestSubmit).not.toHaveBeenCalled();
    expect(mounted.container.textContent).toContain('The file is larger than 2 MB');

    await chooseFile(new File(['101\t2026-12-04 09:00:00\t1\t0\n'], 'good.dat'));
    expect(HTMLFormElement.prototype.requestSubmit).toHaveBeenCalledTimes(1);
    expect(mounted.container.textContent).not.toContain('The file is larger than 2 MB');
  });

  it('states that the upload only makes a preview, and offers settings when no device exists', async () => {
    mounted = await mountForm(<ImportUpload devices={[device]} />);
    expect(mounted.container.textContent).toContain(
      'Up to 2 MB. Upload creates a preview. Commit adds the attendance records.',
    );
    expect(mounted.container.textContent).not.toContain('Nothing is stored');
    // The ordinary submit lives only inside <noscript>, for a browser without JavaScript.
    expect(mounted.container.querySelector('noscript')?.textContent).toContain('Upload file');
    await mounted.unmount();

    mounted = await mountForm(<ImportUpload devices={[]} error="The file is empty." />);
    expect(mounted.container.textContent).toContain('No active device');
    expect(mounted.container.querySelector('[role="alert"]')?.textContent).toBe(
      'The file is empty.',
    );
    expect(mounted.container.querySelector('form')).toBeNull();
    expect(mounted.container.querySelector('a[href="/settings/people/attendance"]')).not.toBeNull();
  });
});

const BATCH = '00000000-0000-4000-8000-0000000000b1';
const USER = '00000000-0000-4000-8000-0000000000a1';
const EMPLOYEE = '00000000-0000-4000-8000-0000000000e1';
const DIGEST = 'd'.repeat(64);

const batchBase: AttendanceImportBatchDetailDto = {
  id: BATCH,
  deviceId: device.id,
  source: 'file',
  fileName: 'attlog.dat',
  fileSha256: 'a'.repeat(64),
  format: 'zk_attlog',
  status: 'previewed',
  rowsTotal: 5,
  rowsNew: 3,
  rowsDuplicate: 1,
  rowsInvalid: 1,
  rowsDigest: null,
  punchMin: '2026-12-04T03:16:13.000Z',
  punchMax: '2026-12-04T12:02:40.000Z',
  importedBy: USER,
  committedAt: null,
  version: 1,
  createdAt: '2026-12-07T06:00:00.000Z',
  updatedAt: '2026-12-07T06:00:00.000Z',
  deviceName: 'Front door',
  importedByName: 'Holly Day',
  previewRows: [
    {
      lineNo: 1,
      deviceUserId: '101',
      punchedAt: '2026-12-04T03:16:13.000Z',
      punchType: '0',
      verifyMode: '1',
      payloadHash: 'b'.repeat(64),
      state: 'new',
    },
    {
      lineNo: 2,
      deviceUserId: '101',
      punchedAt: '2026-12-04T12:02:40.000Z',
      punchType: '0',
      verifyMode: '1',
      payloadHash: 'c'.repeat(64),
      state: 'duplicate',
    },
  ],
  previewErrors: [{ lineNo: 5, rawLine: 'bad line', errorCode: 'bad_format' }],
  openErrors: 0,
};

const committedBatch: AttendanceImportBatchDetailDto = {
  ...batchBase,
  status: 'committed',
  rowsDigest: DIGEST,
  committedAt: '2026-12-07T06:05:00.000Z',
  previewRows: [],
  previewErrors: [],
  openErrors: 1,
};

describe('ImportPreview', () => {
  it('G1 the preview shows the three counts and Commit only while previewed', async () => {
    mounted = await mountForm(<ImportPreview batch={batchBase} canImport />);

    const counts = mounted.container.querySelector('[role="group"][aria-label="Counts"]');
    expect(counts?.textContent).toBe('New3Duplicate1Invalid1');
    expect(buttonNamed('Commit')).not.toBeUndefined();
    expect(buttonNamed('Discard')).not.toBeUndefined();
    expect(mounted.container.querySelector('table caption')?.textContent).toBe('Preview');
    expect(mounted.container.textContent).not.toContain('Committed on');
    await mounted.unmount();

    // A viewer who may not import sees the counts and the rows, never the decision.
    mounted = await mountForm(<ImportPreview batch={batchBase} canImport={false} />);
    expect(buttonNamed('Commit')).toBeUndefined();
    expect(buttonNamed('Discard')).toBeUndefined();
    await mounted.unmount();

    mounted = await mountForm(<ImportPreview batch={committedBatch} canImport />);
    expect(buttonNamed('Commit')).toBeUndefined();
    expect(buttonNamed('Discard')).toBeUndefined();
    expect(mounted.container.textContent).toContain('Committed on');
    expect(mounted.container.textContent).toContain(DIGEST);
  });
});

const openError: AttendanceImportErrorDto = {
  id: '00000000-0000-4000-8000-0000000000f1',
  batchId: BATCH,
  lineNo: 3,
  rawLine: 'not a punch',
  errorCode: 'bad_format',
  status: 'open',
  resolvedBy: null,
  resolvedAt: null,
  resolutionNote: null,
  version: 1,
  createdAt: '2026-12-07T06:05:00.000Z',
  updatedAt: '2026-12-07T06:05:00.000Z',
};

const ignoredError: AttendanceImportErrorDto = {
  ...openError,
  id: '00000000-0000-4000-8000-0000000000f2',
  lineNo: 4,
  status: 'ignored',
  resolvedBy: USER,
  resolvedAt: '2026-12-07T06:10:00.000Z',
  resolutionNote: 'Wrong file, used the corrected export.',
};

describe('ImportErrorQueue', () => {
  it('G2 the error queue offers Resolve and Ignore for open rows only', async () => {
    mounted = await mountForm(<ImportErrorQueue errors={[openError, ignoredError]} canImport />);

    expect(buttonNamed('Resolve line 3')).not.toBeUndefined();
    expect(buttonNamed('Ignore line 3')).not.toBeUndefined();
    expect(buttonNamed('Resolve line 4')).toBeUndefined();
    expect(buttonNamed('Ignore line 4')).toBeUndefined();
    expect(mounted.container.textContent).toContain('Wrong file, used the corrected export.');
    await mounted.unmount();

    // A handled row is final even for a viewer who may import; an open one shows no action to others.
    mounted = await mountForm(<ImportErrorQueue errors={[openError]} canImport={false} />);
    expect(buttonNamed('Resolve line 3')).toBeUndefined();
    expect(buttonNamed('Ignore line 3')).toBeUndefined();
    await mounted.unmount();

    mounted = await mountForm(<ImportErrorQueue errors={[]} canImport />);
    expect(mounted.container.textContent).toContain('No invalid lines');
  });
});

const allDevicesMapping: AttendanceDeviceUserDto = {
  id: '00000000-0000-4000-8000-0000000000c1',
  deviceId: null,
  deviceUserId: '90000',
  employeeId: EMPLOYEE,
  effectiveFrom: '2026-12-01',
  effectiveTo: null,
  createdBy: USER,
  version: 1,
  createdAt: '2026-12-07T06:00:00.000Z',
  updatedAt: '2026-12-07T06:00:00.000Z',
  employee: { id: EMPLOYEE, employeeNo: 'E-1', displayName: 'Anita Break', userId: null },
  deviceName: null,
};

const unmappedUser: UnmappedDeviceUserDto = {
  deviceId: device.id,
  deviceName: 'Front door',
  deviceUserId: '90001',
  punches: 2,
  firstPunchAt: '2026-12-04T03:16:13.000Z',
  lastPunchAt: '2026-12-04T12:02:40.000Z',
};

const employees: EmployeeOption[] = [{ id: EMPLOYEE, name: 'Anita Break', employeeNo: 'E-1' }];

describe('DeviceUserMapping', () => {
  it('G3 the mapping list names all devices and the unmapped table offers Map', async () => {
    mounted = await mountForm(
      <DeviceUserMapping
        mappings={[allDevicesMapping]}
        unmapped={[unmappedUser]}
        devices={[device]}
        employees={employees}
      />,
    );

    const tableByCaption = (caption: string) =>
      Array.from(mounted.container.querySelectorAll('table')).find(
        (table) => table.querySelector('caption')?.textContent === caption,
      );
    const mappingsTable = tableByCaption('Device users');
    expect(mappingsTable?.textContent).toContain('All devices');
    expect(mappingsTable?.textContent).toContain('Open');

    const unmappedTable = tableByCaption('Unmapped device users');
    expect(unmappedTable?.textContent).toContain('Front door');
    expect(unmappedTable?.textContent).toContain('90001');
    expect(unmappedTable?.querySelector('tbody tr')?.children[2]?.textContent).toBe('2');
    expect(buttonNamed('Map 90001 on Front door')).not.toBeUndefined();
    expect(document.querySelector('input[name="employeeId"]')).toBeNull();

    await click(buttonNamed('Map user') ?? null);
    expect(document.querySelector('input[name="employeeId"]')).not.toBeNull();
  });
});

/** Mounts a card with a local prop state so a test can simulate RSC prop refreshes before/after submit. */
async function mountRefreshable<P extends object>(
  Component: (props: P) => React.JSX.Element,
  initialProps: P,
) {
  let updateProps: ((next: P) => void) | undefined;
  function Harness() {
    const [props, setProps] = useState(initialProps);
    updateProps = setProps;
    return <Component {...props} />;
  }
  const view = await mountForm(<Harness />);
  return {
    ...view,
    async rerender(nextProps: P) {
      await act(() => {
        updateProps?.(nextProps);
        return Promise.resolve();
      });
    },
  };
}

async function fillTextarea(element: Element | null, value: string) {
  if (!(element instanceof HTMLTextAreaElement)) throw new Error('Missing textarea');
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
    element,
    value,
  );
  await act(() => {
    element.dispatchEvent(new Event('input', { bubbles: true }));
    return Promise.resolve();
  });
}

describe('CheckinPolicyCard', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps the attempted checkbox values through a refused save and the retry submission', async () => {
    mounted = await mountForm(
      <CheckinPolicyCard value={{ photoRequired: false, locationRequired: false }} version={1} />,
    );
    const photo = mounted.container.querySelector('[role="checkbox"]');
    const location = mounted.container.querySelectorAll('[role="checkbox"]')[1];
    await click(photo);
    await click(location ?? null);

    const form = mounted.container.querySelector('form');
    if (form === null) throw new Error('Missing policy form');
    expect(new FormData(form).get('photoRequired')).toBe('on');
    expect(new FormData(form).get('locationRequired')).toBe('on');

    await submit(mounted.container);
    expect(saveCheckinPolicyAction).toHaveBeenCalledTimes(1);
    expect(mounted.container.textContent).toContain('The policy save was refused.');
    await submit(mounted.container);

    expect(saveCheckinPolicyAction).toHaveBeenCalledTimes(2);
    const retry = (saveCheckinPolicyAction as ReturnType<typeof vi.fn>).mock.calls[1]?.[1] as
      FormData | undefined;
    expect(retry?.get('photoRequired')).toBe('on');
    expect(retry?.get('locationRequired')).toBe('on');
  });

  it('keeps the loaded version with the checkbox draft across prop refresh and refused retries', async () => {
    const saveMock = vi.mocked(saveCheckinPolicyAction);
    saveMock.mockClear();
    saveMock
      .mockResolvedValueOnce({
        status: 'error',
        message: 'This was changed by someone else. Reload to see the latest.',
      })
      .mockResolvedValueOnce({
        status: 'error',
        message: 'This was changed by someone else. Reload to see the latest.',
      });

    const view = await mountRefreshable(CheckinPolicyCard, {
      value: { photoRequired: true, locationRequired: true },
      version: 1,
    });
    mounted = view;

    const form = view.container.querySelector('form');
    if (form === null) throw new Error('Missing policy form');
    expect(new FormData(form).get('expectedVersion')).toBe('1');

    // Simulate B disabling photo at v2 and an unrelated device update refreshing A's props.
    await view.rerender({
      value: { photoRequired: false, locationRequired: true },
      version: 2,
    });

    const checkboxes = view.container.querySelectorAll('[role="checkbox"]');
    expect(checkboxes[0]?.getAttribute('aria-checked')).toBe('true');
    expect(new FormData(form).get('photoRequired')).toBe('on');
    expect(new FormData(form).get('expectedVersion')).toBe('1');

    // A toggles location and submits: it must still submit expectedVersion 1, not silently overwrite v2.
    await click(checkboxes[1] ?? null);
    await submit(view.container);

    expect(saveMock).toHaveBeenCalledTimes(1);
    const first = saveMock.mock.calls[0]?.[1];
    expect(first?.get('photoRequired')).toBe('on');
    expect(first?.get('locationRequired')).toBeNull();
    expect(first?.get('expectedVersion')).toBe('1');
    expect(view.container.textContent).toContain(
      'This was changed by someone else. Reload to see the latest.',
    );

    // Another unrelated refresh (v3) and retry still keep A's draft and originally loaded v1.
    await view.rerender({
      value: { photoRequired: false, locationRequired: false },
      version: 3,
    });
    await submit(view.container);

    expect(saveMock).toHaveBeenCalledTimes(2);
    const retry = saveMock.mock.calls[1]?.[1];
    expect(retry?.get('photoRequired')).toBe('on');
    expect(retry?.get('locationRequired')).toBeNull();
    expect(retry?.get('expectedVersion')).toBe('1');
  });

  it('adopts refreshed props after a successful save so a later intentional edit uses the new version', async () => {
    const saveMock = vi.mocked(saveCheckinPolicyAction);
    saveMock.mockClear();
    saveMock
      .mockResolvedValueOnce({ status: 'ok', message: 'Check-in rules saved.' })
      .mockResolvedValueOnce({ status: 'ok', message: 'Check-in rules saved.' });

    const view = await mountRefreshable(CheckinPolicyCard, {
      value: { photoRequired: true, locationRequired: true },
      version: 1,
    });
    mounted = view;

    const checkboxes = () => view.container.querySelectorAll('[role="checkbox"]');
    await click(checkboxes()[0] ?? null);
    await submit(view.container);

    expect(saveMock).toHaveBeenCalledTimes(1);
    expect(saveMock.mock.calls[0]?.[1]?.get('photoRequired')).toBeNull();
    expect(saveMock.mock.calls[0]?.[1]?.get('locationRequired')).toBe('on');
    expect(saveMock.mock.calls[0]?.[1]?.get('expectedVersion')).toBe('1');

    // Next.js revalidates the page after success and delivers v2 props.
    await view.rerender({
      value: { photoRequired: false, locationRequired: true },
      version: 2,
    });

    const form = view.container.querySelector('form');
    if (form === null) throw new Error('Missing policy form');
    expect(new FormData(form).get('expectedVersion')).toBe('2');
    expect(checkboxes()[0]?.getAttribute('aria-checked')).toBe('false');
    expect(checkboxes()[1]?.getAttribute('aria-checked')).toBe('true');

    // A later intentional edit submits against v2.
    await click(checkboxes()[1] ?? null);
    await submit(view.container);

    expect(saveMock).toHaveBeenCalledTimes(2);
    expect(saveMock.mock.calls[1]?.[1]?.get('photoRequired')).toBeNull();
    expect(saveMock.mock.calls[1]?.[1]?.get('locationRequired')).toBeNull();
    expect(saveMock.mock.calls[1]?.[1]?.get('expectedVersion')).toBe('2');

    // Revalidation after the second save delivers v3, and any later unrelated refresh (v4) keeps v3.
    await view.rerender({
      value: { photoRequired: false, locationRequired: false },
      version: 3,
    });
    expect(new FormData(form).get('expectedVersion')).toBe('3');
    await view.rerender({
      value: { photoRequired: true, locationRequired: true },
      version: 4,
    });
    expect(new FormData(form).get('expectedVersion')).toBe('3');
    expect(checkboxes()[0]?.getAttribute('aria-checked')).toBe('false');
  });

  it('keeps newer checkbox edits when a queued save resolves after an earlier failed save', async () => {
    let resolveFirst!: (value: { status: 'error'; message: string }) => void;
    let resolveSecond!: (value: { status: 'ok'; message: string }) => void;
    const saveMock = vi.mocked(saveCheckinPolicyAction);
    saveMock.mockReset();
    saveMock
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSecond = resolve;
          }),
      );

    const view = await mountRefreshable(CheckinPolicyCard, {
      value: { photoRequired: true, locationRequired: true },
      version: 1,
    });
    mounted = view;

    const checkboxes = () => view.container.querySelectorAll('[role="checkbox"]');
    const form = view.container.querySelector('form');
    if (form === null) throw new Error('Missing policy form');

    // Submit first save (photo=false, location=true), leaving it in flight.
    await click(checkboxes()[0] ?? null);
    await act(async () => {
      form.requestSubmit();
      await Promise.resolve();
    });

    // While first save is in flight, toggle location and queue a second save, then toggle photo back on.
    await click(checkboxes()[1] ?? null);
    await act(async () => {
      form.requestSubmit();
      await Promise.resolve();
    });
    await click(checkboxes()[0] ?? null);

    expect(checkboxes()[0]?.getAttribute('aria-checked')).toBe('true');
    expect(checkboxes()[1]?.getAttribute('aria-checked')).toBe('false');

    await act(async () => {
      resolveFirst({ status: 'error', message: 'Temporary error.' });
      await Promise.resolve();
    });
    await act(async () => {
      resolveSecond({ status: 'ok', message: 'Check-in rules saved.' });
      await Promise.resolve();
    });

    // Revalidation brings back the second save's server state (false, false, v2).
    await view.rerender({
      value: { photoRequired: false, locationRequired: false },
      version: 2,
    });

    expect(checkboxes()[0]?.getAttribute('aria-checked')).toBe('true');
    expect(checkboxes()[1]?.getAttribute('aria-checked')).toBe('false');
    expect(new FormData(form).get('expectedVersion')).toBe('2');
  });
});

describe('ConsentTextCard', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps unsaved consent text and loaded version across prop refresh and refused retries', async () => {
    const saveMock = vi.mocked(saveConsentTextAction);
    saveMock.mockReset();
    saveMock.mockResolvedValue({
      status: 'error',
      message: 'This was changed by someone else. Reload to see the latest.',
    });

    const view = await mountRefreshable(ConsentTextCard, {
      value: 'Original consent v1',
      version: 1,
    });
    mounted = view;

    const textarea = view.container.querySelector('textarea[name="text"]');
    const form = view.container.querySelector('form');
    if (form === null) throw new Error('Missing consent form');
    await fillTextarea(textarea, 'Unsaved draft from A');

    // B updates consent text to v2 and an unrelated refresh updates A's props.
    await view.rerender({
      value: 'Updated by B v2',
      version: 2,
    });

    expect((textarea as HTMLTextAreaElement).value).toBe('Unsaved draft from A');
    expect(new FormData(form).get('expectedVersion')).toBe('1');

    await submit(view.container);
    expect(saveMock).toHaveBeenCalledTimes(1);
    expect(saveMock.mock.calls[0]?.[1]?.get('text')).toBe('Unsaved draft from A');
    expect(saveMock.mock.calls[0]?.[1]?.get('expectedVersion')).toBe('1');
    expect(view.container.textContent).toContain(
      'This was changed by someone else. Reload to see the latest.',
    );

    // Retry still keeps A's unsaved text and v1 even after another prop refresh.
    await view.rerender({
      value: 'Updated by B v3',
      version: 3,
    });
    await submit(view.container);
    expect(saveMock).toHaveBeenCalledTimes(2);
    expect(saveMock.mock.calls[1]?.[1]?.get('text')).toBe('Unsaved draft from A');
    expect(saveMock.mock.calls[1]?.[1]?.get('expectedVersion')).toBe('1');
  });

  it('adopts refreshed consent text and version after success so a later intentional edit uses the new version', async () => {
    const saveMock = vi.mocked(saveConsentTextAction);
    saveMock.mockReset();
    saveMock
      .mockResolvedValueOnce({
        status: 'ok',
        message: 'Consent text saved. People accept it again before their next check-in.',
      })
      .mockResolvedValueOnce({
        status: 'ok',
        message: 'Consent text saved. People accept it again before their next check-in.',
      });

    const view = await mountRefreshable(ConsentTextCard, {
      value: 'Initial v1',
      version: 1,
    });
    mounted = view;

    const textarea = view.container.querySelector('textarea[name="text"]') as HTMLTextAreaElement;
    const form = view.container.querySelector('form');
    if (form === null) throw new Error('Missing consent form');

    await fillTextarea(textarea, '  First save  ');
    await submit(view.container);

    expect(saveMock).toHaveBeenCalledTimes(1);
    expect(saveMock.mock.calls[0]?.[1]?.get('text')).toBe('  First save  ');
    expect(saveMock.mock.calls[0]?.[1]?.get('expectedVersion')).toBe('1');

    // Revalidated props bring back the trimmed saved value and v2.
    await view.rerender({
      value: 'First save',
      version: 2,
    });

    expect(textarea.value).toBe('First save');
    expect(new FormData(form).get('expectedVersion')).toBe('2');

    await fillTextarea(textarea, 'Second save');
    await submit(view.container);

    expect(saveMock).toHaveBeenCalledTimes(2);
    expect(saveMock.mock.calls[1]?.[1]?.get('text')).toBe('Second save');
    expect(saveMock.mock.calls[1]?.[1]?.get('expectedVersion')).toBe('2');

    // Revalidation after the second save delivers v3, and a later unrelated refresh (v4) keeps v3.
    await view.rerender({
      value: 'Second save',
      version: 3,
    });
    expect(new FormData(form).get('expectedVersion')).toBe('3');
    await view.rerender({
      value: 'Changed by B v4',
      version: 4,
    });
    expect(textarea.value).toBe('Second save');
    expect(new FormData(form).get('expectedVersion')).toBe('3');
  });

  it('does not rebase a successful save onto a later version written by someone else', async () => {
    const saveMock = vi.mocked(saveConsentTextAction);
    saveMock.mockReset();
    saveMock.mockResolvedValue({ status: 'ok', message: 'Consent text saved.' });

    const view = await mountRefreshable(ConsentTextCard, {
      value: 'Initial v1',
      version: 1,
    });
    mounted = view;

    const form = view.container.querySelector('form');
    if (form === null) throw new Error('Missing consent form');
    await fillTextarea(view.container.querySelector('textarea[name="text"]'), 'A saved at v2');
    await submit(view.container);

    // A's action succeeded at v2, then B wrote v3 before A received the refreshed props.
    await view.rerender({ value: 'B saved at v3', version: 3 });

    const textarea = view.container.querySelector('textarea[name="text"]');
    expect(textarea).toBeInstanceOf(HTMLTextAreaElement);
    expect((textarea as HTMLTextAreaElement).value).toBe('A saved at v2');
    expect(new FormData(form).get('expectedVersion')).toBe('1');

    await submit(view.container);
    expect(saveMock).toHaveBeenCalledTimes(2);
    expect(saveMock.mock.calls[1]?.[1]?.get('text')).toBe('A saved at v2');
    expect(saveMock.mock.calls[1]?.[1]?.get('expectedVersion')).toBe('1');
  });

  it('keeps a newer local draft edited while an earlier save is in flight and another save is queued', async () => {
    let resolveFirst!: (value: { status: 'error'; message: string }) => void;
    let resolveSecond!: (value: { status: 'ok'; message: string }) => void;
    const saveMock = vi.mocked(saveConsentTextAction);
    saveMock.mockReset();
    saveMock
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSecond = resolve;
          }),
      );

    const view = await mountRefreshable(ConsentTextCard, {
      value: 'Initial v1',
      version: 1,
    });
    mounted = view;

    const textarea = view.container.querySelector('textarea[name="text"]') as HTMLTextAreaElement;
    const form = view.container.querySelector('form');
    if (form === null) throw new Error('Missing consent form');

    // Submit first save and leave it in flight.
    await fillTextarea(textarea, 'First attempt');
    await act(async () => {
      form.requestSubmit();
      await Promise.resolve();
    });

    // While first save is in flight, queue a second save, then keep editing locally.
    await fillTextarea(textarea, 'Queued save');
    await act(async () => {
      form.requestSubmit();
      await Promise.resolve();
    });
    await fillTextarea(textarea, 'Newer unsaved draft');

    await act(async () => {
      resolveFirst({ status: 'error', message: 'Temporary failure.' });
      await Promise.resolve();
    });
    await act(async () => {
      resolveSecond({ status: 'ok', message: 'Consent text saved.' });
      await Promise.resolve();
    });

    // Revalidation brings back the second save's server value at v2; the newer draft must stay intact.
    await view.rerender({ value: 'Queued save', version: 2 });

    expect(textarea.value).toBe('Newer unsaved draft');
    expect(new FormData(form).get('expectedVersion')).toBe('2');

    // Next save submits the newer draft against v2.
    saveMock.mockResolvedValueOnce({ status: 'ok', message: 'Consent text saved.' });
    await submit(view.container);
    expect(saveMock).toHaveBeenCalledTimes(3);
    expect(saveMock.mock.calls[2]?.[1]?.get('text')).toBe('Newer unsaved draft');
    expect(saveMock.mock.calls[2]?.[1]?.get('expectedVersion')).toBe('2');
  });

  it('keeps saved-version tracking when an earlier save succeeds and a queued save fails stale', async () => {
    let resolveFirst!: (value: { status: 'ok'; message: string }) => void;
    let resolveSecond!: (value: { status: 'error'; message: string }) => void;
    const saveMock = vi.mocked(saveConsentTextAction);
    saveMock.mockReset();
    saveMock
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSecond = resolve;
          }),
      );

    const view = await mountRefreshable(ConsentTextCard, {
      value: 'Initial v1',
      version: 1,
    });
    mounted = view;

    const textarea = view.container.querySelector('textarea[name="text"]') as HTMLTextAreaElement;
    const form = view.container.querySelector('form');
    if (form === null) throw new Error('Missing consent form');

    await fillTextarea(textarea, 'First save');
    await act(async () => {
      form.requestSubmit();
      await Promise.resolve();
    });

    await fillTextarea(textarea, 'Second draft');
    await act(async () => {
      form.requestSubmit();
      await Promise.resolve();
    });

    await act(async () => {
      resolveFirst({ status: 'ok', message: 'Consent text saved.' });
      await Promise.resolve();
    });
    await act(async () => {
      resolveSecond({
        status: 'error',
        message: 'This was changed by someone else. Reload to see the latest.',
      });
      await Promise.resolve();
    });

    // Revalidation from the first save delivers v2; Second draft stays and adopts v2.
    await view.rerender({ value: 'First save', version: 2 });

    expect(textarea.value).toBe('Second draft');
    expect(new FormData(form).get('expectedVersion')).toBe('2');
  });

  it('keeps an in-flight local edit and still refuses rebasing when another admin saves first', async () => {
    let resolveSave!: (value: { status: 'ok'; message: string }) => void;
    const saveMock = vi.mocked(saveConsentTextAction);
    saveMock.mockReset();
    saveMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSave = resolve;
        }),
    );

    const view = await mountRefreshable(ConsentTextCard, {
      value: 'Initial v1',
      version: 1,
    });
    mounted = view;

    const textarea = view.container.querySelector('textarea[name="text"]') as HTMLTextAreaElement;
    const form = view.container.querySelector('form');
    if (form === null) throw new Error('Missing consent form');

    await fillTextarea(textarea, 'A saved v2');
    await act(async () => {
      form.requestSubmit();
      await Promise.resolve();
    });

    // Edit while the save is still in flight.
    await fillTextarea(textarea, 'Newer local edit');

    await act(async () => {
      resolveSave({ status: 'ok', message: 'Consent text saved.' });
      await Promise.resolve();
    });

    // Another admin wrote v3 before A received v2 props.
    await view.rerender({ value: 'B saved v3', version: 3 });

    expect(textarea.value).toBe('Newer local edit');
    expect(new FormData(form).get('expectedVersion')).toBe('1');
  });
});
