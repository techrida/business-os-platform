// @vitest-environment jsdom
import { act, useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mountForm } from '@/test/form-interactions';
import { uploadPmDocument } from './pm-client';
import { PmDocumentUpload } from './pm-document-upload';
import type { PmUploadedFile } from './pm-types';

vi.mock('./pm-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./pm-client')>()),
  uploadPmDocument: vi.fn(),
}));

const projectId = '00000000-0000-4000-8000-000000000001';
const uploaded: PmUploadedFile = {
  documentId: '00000000-0000-4000-8000-000000000002',
  versionId: '00000000-0000-4000-8000-000000000003',
  filename: 'Report.pdf',
  sizeBytes: 6,
  mimeType: 'application/pdf',
  declaredMime: 'application/pdf',
  status: 'clean',
};
let mounted: Awaited<ReturnType<typeof mountForm>>;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.mocked(uploadPmDocument).mockReset();
});
afterEach(async () => {
  await mounted?.unmount();
});

it.each([false, true])('reports batch progress even when upload fails: %s', async (fails) => {
  const onUploadingChange = vi.fn();
  let resolveUpload!: (file: PmUploadedFile) => void;
  let rejectUpload!: (error: Error) => void;
  vi.mocked(uploadPmDocument).mockReturnValueOnce(
    new Promise((resolve, reject) => {
      resolveUpload = resolve;
      rejectUpload = reject;
    }),
  );

  function Harness() {
    const [files, setFiles] = useState<PmUploadedFile[]>([]);
    return (
      <PmDocumentUpload
        projectId={projectId}
        ownerType="project_shared_document"
        ownerId={projectId}
        files={files}
        onFilesChange={setFiles}
        onUploadingChange={onUploadingChange}
      />
    );
  }
  mounted = await mountForm(<Harness />);
  expect(onUploadingChange).not.toHaveBeenCalled();
  const input = mounted.container.querySelector<HTMLInputElement>('input[type=file]')!;
  const chosen = new File(['report'], uploaded.filename, { type: uploaded.mimeType });
  Object.defineProperty(input, 'files', { configurable: true, value: [chosen] });
  await act(() => Promise.resolve(input.dispatchEvent(new Event('change', { bubbles: true }))));
  expect(uploadPmDocument).toHaveBeenCalledWith(
    projectId,
    'project_shared_document',
    projectId,
    chosen,
  );
  expect(onUploadingChange.mock.calls).toEqual([[true]]);
  await act(() => {
    if (fails) rejectUpload(new Error('Upload failed'));
    else resolveUpload(uploaded);
    return Promise.resolve();
  });
  expect(onUploadingChange.mock.calls).toEqual([[true], [false]]);
  if (fails)
    expect(mounted.container.querySelector('[role=alert]')?.textContent).toContain('Upload failed');
  else expect(mounted.container.textContent).toContain(uploaded.filename);
});
