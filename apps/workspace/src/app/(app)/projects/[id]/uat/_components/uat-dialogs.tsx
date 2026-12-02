'use client';

import { useState, type ReactNode } from 'react';
import {
  CreateUatSessionBodySchema,
  P5ReasonSchema,
  RequestUatWaiverBodySchema,
  type UatSessionDto,
} from '@bos/contracts';
import { PmDocumentUpload } from '@/components/pm/pm-document-upload';
import type { PmUploadedFile } from '@/components/pm/pm-types';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Combobox } from '@/components/ui/combobox';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Textarea } from '@/components/ui/field';
import { Tooltip } from '@/components/ui/tooltip';
import type { UatCommand } from '../actions';
import styles from './uat.module.css';

export type RunCommand = (command: UatCommand, success: string) => Promise<boolean>;
export type MilestoneOption = { id: string; label: string };

type DraftCase = { key: number; title: string; steps: string; expectedResult: string };
const blankCase = (key: number): DraftCase => ({ key, title: '', steps: '', expectedResult: '' });

export function CreatePackageDialog({
  projectId,
  milestones,
  upload,
  run,
  trigger,
}: {
  projectId: string;
  milestones: MilestoneOption[];
  upload: boolean;
  run: RunCommand;
  trigger: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [title, setTitle] = useState('');
  const [milestoneId, setMilestoneId] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [testCases, setTestCases] = useState([blankCase(1)]);
  const [nextKey, setNextKey] = useState(2);
  const [files, setFiles] = useState<PmUploadedFile[]>([]);
  const [uploading, setUploading] = useState(false);
  const parsed = CreateUatSessionBodySchema.safeParse({
    projectId,
    title,
    milestoneId: milestoneId || null,
    testCases: testCases.map(({ title, steps, expectedResult }) => ({
      title,
      ...(steps ? { steps } : {}),
      ...(expectedResult ? { expectedResult } : {}),
    })),
    documentIds: files.map((file) => file.documentId),
  });
  const allClean = files.every((file) => file.status === 'clean');
  function updateCase(key: number, field: 'title' | 'steps' | 'expectedResult', value: string) {
    setTestCases((cases) => cases.map((c) => (c.key === key ? { ...c, [field]: value } : c)));
  }
  async function create() {
    if (!parsed.success || !allClean || pending || uploading) return;
    setPending(true);
    try {
      if (await run({ kind: 'create', body: parsed.data }, 'UAT draft created.')) {
        setOpen(false);
        setTitle('');
        setMilestoneId('');
        setTestCases([blankCase(1)]);
        setNextKey(2);
        setFiles([]);
      }
    } finally {
      setPending(false);
    }
  }
  return (
    <Dialog
      trigger={trigger}
      open={open}
      onOpenChange={setOpen}
      title="Create UAT package"
      description="Prepare a draft test package before sending it to the customer."
      size="large"
      locked={pending}
      closeOnOutsideClick={false}
      footer={
        <>
          <Button variant="secondary" disabled={pending} onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Tooltip
            content={
              uploading
                ? 'Wait for file uploads to finish.'
                : !allClean
                  ? 'Wait for all attachment scans to finish successfully.'
                  : !parsed.success
                    ? 'Enter a package title and at least one titled test case.'
                    : 'Create this package as a draft.'
            }
          >
            <span tabIndex={!parsed.success || !allClean || uploading ? 0 : undefined}>
              <Button
                disabled={pending || !parsed.success || !allClean || uploading}
                onClick={() => void create()}
              >
                Create draft
              </Button>
            </span>
          </Tooltip>
        </>
      }
    >
      <div className={styles.stack}>
        <Field label="Package title">
          {(control) => (
            <Input
              {...control}
              value={title}
              maxLength={200}
              required
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Checkout acceptance"
            />
          )}
        </Field>
        <Field label="Milestone" optional>
          {(control) => (
            <Combobox
              id={control.id}
              labelledBy={control['aria-labelledby']}
              describedBy={control['aria-describedby']}
              options={milestones}
              value={milestoneId}
              onChange={setMilestoneId}
              open={pickerOpen}
              onOpenChange={setPickerOpen}
              searchIcon
              placeholder="Find a milestone"
            />
          )}
        </Field>
        <div className={styles.caseHeader}>
          <h3 className={styles.sectionTitle}>Test cases</h3>
          <Button
            variant="secondary"
            size="small"
            disabled={testCases.length >= 500 || pending}
            onClick={() => {
              setTestCases((cases) => [...cases, blankCase(nextKey)]);
              setNextKey((key) => key + 1);
            }}
          >
            Add test case
          </Button>
        </div>
        {testCases.map((testCase, index) => (
          <div className={styles.testCase} key={testCase.key}>
            <div className={styles.caseHeader}>
              <strong>Test case {index + 1}</strong>
              {testCases.length > 1 && (
                <Button
                  size="small"
                  variant="ghost"
                  aria-label={`Remove test case ${index + 1}`}
                  disabled={pending}
                  onClick={() =>
                    setTestCases((cases) => cases.filter((c) => c.key !== testCase.key))
                  }
                >
                  Remove
                </Button>
              )}
            </div>
            <Field label={`Test case ${index + 1} title`}>
              {(control) => (
                <Input
                  {...control}
                  required
                  maxLength={300}
                  value={testCase.title}
                  onChange={(e) => updateCase(testCase.key, 'title', e.target.value)}
                />
              )}
            </Field>
            <Field label="Steps" optional>
              {(control) => (
                <Textarea
                  {...control}
                  maxLength={10000}
                  value={testCase.steps}
                  onChange={(e) => updateCase(testCase.key, 'steps', e.target.value)}
                />
              )}
            </Field>
            <Field label="Expected result" optional>
              {(control) => (
                <Textarea
                  {...control}
                  maxLength={5000}
                  value={testCase.expectedResult}
                  onChange={(e) => updateCase(testCase.key, 'expectedResult', e.target.value)}
                />
              )}
            </Field>
          </div>
        ))}
        <h3 className={styles.sectionTitle}>
          Attachments <small className={styles.note}>Optional</small>
        </h3>
        {upload ? (
          <PmDocumentUpload
            projectId={projectId}
            ownerId={projectId}
            ownerType="project_shared_document"
            files={files}
            onFilesChange={setFiles}
            onUploadingChange={setUploading}
            disabled={pending || uploading}
          />
        ) : (
          <p className={styles.note}>Document upload permission is required to attach files.</p>
        )}
      </div>
    </Dialog>
  );
}

export function WaiverDialog({ pkg, run }: { pkg: UatSessionDto; run: RunCommand }) {
  const critical = pkg.observations.filter((o) => o.severity === 'critical' && o.status === 'open');
  const [open, setOpen] = useState(false);
  const [selection, setSelection] = useState<string[]>([]);
  const [reason, setReason] = useState('');
  const [pending, setPending] = useState(false);
  const parsed = RequestUatWaiverBodySchema.safeParse({
    expectedVersion: pkg.version,
    observationIds: selection,
    reason,
  });
  const valid = parsed.success && P5ReasonSchema.safeParse(reason).success;
  function changeOpen(next: boolean) {
    if (next) {
      setSelection(critical.map((o) => o.id));
      setReason('');
    }
    setOpen(next);
  }
  async function request() {
    if (!parsed.success || pending) return;
    setPending(true);
    try {
      if (
        await run(
          { kind: 'waiver', sessionId: pkg.id, body: parsed.data },
          'Management waiver requested.',
        )
      )
        setOpen(false);
    } finally {
      setPending(false);
    }
  }
  return (
    <Dialog
      trigger={<Button variant="secondary">Request Management waiver</Button>}
      open={open}
      onOpenChange={changeOpen}
      locked={pending}
      closeOnOutsideClick={false}
      title="Request Management waiver"
      description="Choose the critical observations to waive."
      footer={
        <>
          <Button variant="secondary" disabled={pending} onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Tooltip
            content={
              !valid
                ? 'Select at least one observation and enter a reason.'
                : 'Request approval for the selected observations.'
            }
          >
            <span tabIndex={!valid ? 0 : undefined}>
              <Button disabled={pending || !valid} onClick={() => void request()}>
                Request waiver
              </Button>
            </span>
          </Tooltip>
        </>
      }
    >
      <div className={styles.stack}>
        {critical.map((o) => (
          <label className={styles.checkRow} key={o.id}>
            <Checkbox
              checked={selection.includes(o.id)}
              disabled={pending}
              onCheckedChange={(checked) =>
                setSelection((current) =>
                  checked ? [...current, o.id] : current.filter((id) => id !== o.id),
                )
              }
            />
            <span>{o.description}</span>
          </label>
        ))}
        <Field label="Reason">
          {(control) => (
            <Textarea
              {...control}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              maxLength={2000}
              required
              placeholder="Explain why these observations can be waived"
            />
          )}
        </Field>
        <p className={styles.note}>
          Management approves; the Founder too when the project&apos;s contract value is above NPR
          1,000,000. An approved waiver unblocks closure and UAT billing.
        </p>
      </div>
    </Dialog>
  );
}
