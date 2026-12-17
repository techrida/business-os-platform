'use client';

import { useState } from 'react';
import type { ApprovalRequestDto, UatObservationDto, UatSessionDto } from '@bos/contracts';
import { hasBlockingObservation } from '@bos/contracts/constants';
import { useRouter } from 'next/navigation';
import { downloadHref, previewHref, type FileView } from '@/components/p2/crm/verification-file';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { FilePreviewDialog } from '@/components/ui/file-preview-dialog';
import { PageHeader } from '@/components/ui/page';
import { FactList, Panel } from '@/components/ui/panel';
import { StatusTimeline, type TimelineTone } from '@/components/ui/status-timeline';
import { Table, Td, Th } from '@/components/ui/table';
import { toast } from '@/components/ui/toast';
import { Tooltip } from '@/components/ui/tooltip';
import { humanizeKey } from '@/lib/kernel-ui';
import { mutateUat } from '../actions';
import type { uatCapabilities } from '../access';
import {
  CreatePackageDialog,
  WaiverDialog,
  type MilestoneOption,
  type RunCommand,
} from './uat-dialogs';
import styles from './uat.module.css';

type Props = {
  projectId: string;
  sessions: UatSessionDto[];
  milestones: MilestoneOption[];
  capabilities: ReturnType<typeof uatCapabilities>;
  files: Record<string, FileView | null>;
  approvals: Record<string, ApprovalRequestDto | null>;
  names: Record<string, string>;
};

const statusLabels = {
  draft: 'Draft',
  sent_to_customer: 'Sent',
  accepted: 'Accepted',
  accepted_with_observations: 'Accepted with observations',
  rejected: 'Rejected',
} as const;
const statusTones = {
  draft: 'neutral',
  sent_to_customer: 'info',
  accepted: 'success',
  accepted_with_observations: 'warning',
  rejected: 'error',
} as const;
const severityTones = {
  critical: 'error',
  major: 'warning',
  minor: 'info',
  cosmetic: 'neutral',
} as const;
const observationTones = {
  open: 'warning',
  fixed: 'success',
  waived: 'info',
  closed: 'success',
} as const;
const resultTones = { not_run: 'neutral', passed: 'success', failed: 'error' } as const;
const stepTones: Record<string, TimelineTone> = {
  approved: 'done',
  rejected: 'error',
  returned: 'warning',
  active: 'current',
  pending: 'upcoming',
};
const date = (value: string) =>
  new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'Asia/Kathmandu' }).format(
    new Date(value),
  );
function DateValue({ value }: { value: string | null }) {
  return value ? <time dateTime={value}>{date(value)}</time> : '—';
}

function Attachments({ ids, files }: { ids: string[]; files: Props['files'] }) {
  if (!ids.length) return <span className={styles.note}>None</span>;
  return (
    <div className={styles.row}>
      {ids.map((id) => {
        const file = files[id];
        return file ? (
          <FilePreviewDialog
            key={id}
            name={file.filename}
            mimeType={file.mimeType}
            previewUrl={previewHref(file)}
            downloadUrl={downloadHref(file)}
            downloadInApp
            trigger={
              <Button
                size="small"
                variant="secondary"
                className={styles.fileButton}
                disabled={file.status !== 'clean'}
              >
                {file.filename}
              </Button>
            }
          />
        ) : (
          <span key={id} className={styles.note}>
            Attachment unavailable
          </span>
        );
      })}
    </div>
  );
}

function WaiverStatus({
  observation,
  approvals,
  names,
}: {
  observation: UatObservationDto;
  approvals: Props['approvals'];
  names: Props['names'];
}) {
  if (observation.status !== 'waived') return null;
  const approval = observation.waiverApprovalRequestId
    ? approvals[observation.waiverApprovalRequestId]
    : null;
  return (
    <div className={styles.stack}>
      <span>
        Waiver:{' '}
        <Badge
          tone={
            approval?.status === 'approved' || (!approval && observation.waiverApprovalRequestId)
              ? 'success'
              : 'neutral'
          }
        >
          {approval
            ? humanizeKey(approval.status)
            : observation.waiverApprovalRequestId
              ? 'Approved'
              : 'Status unavailable'}
        </Badge>
      </span>
      {approval && approval.steps.length > 0 && (
        <StatusTimeline
          label="Waiver approval steps"
          steps={approval.steps.map((step) => {
            const decision = approval.actions.findLast(
              (action) =>
                action.actorUserId === step.decidedBy &&
                action.action ===
                  (step.status === 'approved'
                    ? 'approve'
                    : step.status === 'rejected'
                      ? 'reject'
                      : 'return'),
            );
            const person = step.decidedBy ? (names[step.decidedBy] ?? 'Name unavailable') : null;
            return {
              key: step.seq,
              title: step.reason,
              status: humanizeKey(step.status),
              tone: stepTones[step.status] ?? 'muted',
              detail: person ? (
                <>
                  {person}
                  {decision ? (
                    <>
                      {' '}
                      · <DateValue value={decision.createdAt} />
                      {decision.comment ? (
                        <>
                          <br />
                          {decision.comment}
                        </>
                      ) : null}
                    </>
                  ) : null}
                </>
              ) : null,
            };
          })}
        />
      )}
    </div>
  );
}

function ResolveControls({
  pkg,
  observation,
  run,
  busy,
}: {
  pkg: UatSessionDto;
  observation: UatObservationDto;
  run: RunCommand;
  busy: boolean;
}) {
  return (
    <div className={styles.actions}>
      <Tooltip
        content={
          observation.status !== 'open'
            ? 'Only open observations can be marked fixed.'
            : 'Mark the observation fixed.'
        }
      >
        <Button
          size="small"
          variant="secondary"
          aria-disabled={busy || observation.status !== 'open'}
          onClick={() => {
            if (!busy && observation.status === 'open')
              void run(
                {
                  kind: 'resolve',
                  sessionId: pkg.id,
                  observationId: observation.id,
                  body: { status: 'fixed', expectedVersion: pkg.version },
                },
                'Observation marked fixed.',
              );
          }}
        >
          Mark fixed
        </Button>
      </Tooltip>
      {observation.status === 'open' || observation.status === 'fixed' ? (
        <ConfirmDialog
          trigger={
            <Button size="small" variant="secondary" disabled={busy}>
              Close observation
            </Button>
          }
          title="Close observation?"
          description="This observation will be marked closed."
          confirmLabel="Close observation"
          onConfirm={() =>
            run(
              {
                kind: 'resolve',
                sessionId: pkg.id,
                observationId: observation.id,
                body: { status: 'closed', expectedVersion: pkg.version },
              },
              'Observation closed.',
            )
          }
        />
      ) : (
        <Tooltip content="Only open or fixed observations can be closed.">
          <Button size="small" variant="secondary" aria-disabled="true">
            Close observation
          </Button>
        </Tooltip>
      )}
    </div>
  );
}

function PackagePanel({
  pkg,
  capabilities,
  milestones,
  files,
  approvals,
  names,
  run,
  busy,
}: Omit<Props, 'sessions' | 'projectId'> & { pkg: UatSessionDto; run: RunCommand; busy: boolean }) {
  const blocking = hasBlockingObservation(pkg.observations);
  const openCritical = pkg.observations.some(
    (o) => o.status === 'open' && o.severity === 'critical',
  );
  return (
    <Panel
      headingLevel={3}
      title={
        <span className={styles.row}>
          {pkg.title}
          <Badge tone={statusTones[pkg.status]}>{statusLabels[pkg.status]}</Badge>
        </span>
      }
      actions={
        <div className={styles.row}>
          {capabilities.submit && pkg.status === 'draft' && (
            <ConfirmDialog
              trigger={<Button disabled={busy}>Send to customer</Button>}
              title="Send UAT package to customer?"
              description="The package will be sent for customer acceptance and the project moves to UAT."
              confirmLabel="Send to customer"
              onConfirm={() =>
                run(
                  { kind: 'send', sessionId: pkg.id, body: { expectedVersion: pkg.version } },
                  'UAT package sent to customer.',
                )
              }
            />
          )}
          {capabilities.waiver && openCritical && <WaiverDialog pkg={pkg} run={run} />}
        </div>
      }
    >
      <div className={styles.stack}>
        {blocking && (
          <div>
            <Badge tone="error">Blocks closure and UAT billing</Badge>
          </div>
        )}
        <FactList
          facts={[
            {
              key: 'milestone',
              label: 'Linked milestone',
              value: pkg.milestoneId
                ? (milestones.find((m) => m.id === pkg.milestoneId)?.label ??
                  'Milestone unavailable')
                : 'None',
            },
            { key: 'sent', label: 'Sent date', value: <DateValue value={pkg.sentAt} /> },
            { key: 'signed', label: 'Sign-off date', value: <DateValue value={pkg.signedOffAt} /> },
            {
              key: 'signer',
              label: 'Signed off by',
              value: pkg.signedOffByUserId
                ? (names[pkg.signedOffByUserId] ?? 'Name unavailable')
                : '—',
            },
          ]}
        />
        <h4 className={styles.sectionTitle}>Package attachments</h4>
        <Attachments ids={pkg.documentIds} files={files} />
        <h4 className={styles.sectionTitle}>Test cases</h4>
        {pkg.testCases.length > 0 ? (
          <Table caption={`Test cases for ${pkg.title}`} minWidth={520}>
            <thead>
              <tr>
                <Th>Test case</Th>
                <Th>Steps</Th>
                <Th>Expected result</Th>
                <Th>Result</Th>
              </tr>
            </thead>
            <tbody>
              {pkg.testCases.map((testCase) => (
                <tr key={testCase.id}>
                  <Td>{testCase.title}</Td>
                  <Td className={styles.description}>{testCase.steps || '—'}</Td>
                  <Td className={styles.description}>{testCase.expectedResult || '—'}</Td>
                  <Td>
                    <Badge tone={resultTones[testCase.result]}>
                      {humanizeKey(testCase.result)}
                    </Badge>
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        ) : (
          <p className={styles.note}>No test cases.</p>
        )}
        <h4 className={styles.sectionTitle}>Observations</h4>
        {pkg.observations.length > 0 ? (
          <Table
            caption={`Observations for ${pkg.title}`}
            minWidth={capabilities.write ? 740 : 620}
          >
            <thead>
              <tr>
                <Th>Severity</Th>
                <Th>Description</Th>
                <Th>Status</Th>
                <Th>Attachments</Th>
                {capabilities.write && <Th pinned>Actions</Th>}
              </tr>
            </thead>
            <tbody>
              {pkg.observations.map((observation) => (
                <tr key={observation.id}>
                  <Td>
                    <Badge tone={severityTones[observation.severity]}>
                      {humanizeKey(observation.severity)}
                    </Badge>
                  </Td>
                  <Td className={styles.description}>{observation.description}</Td>
                  <Td>
                    <div className={styles.stack}>
                      <Badge tone={observationTones[observation.status]}>
                        {humanizeKey(observation.status)}
                      </Badge>
                      {hasBlockingObservation([observation]) && (
                        <Badge tone="error">Blocks closure and UAT billing</Badge>
                      )}
                      <WaiverStatus observation={observation} approvals={approvals} names={names} />
                    </div>
                  </Td>
                  <Td>
                    <Attachments ids={observation.documentIds} files={files} />
                  </Td>
                  {capabilities.write && (
                    <Td pinned>
                      <ResolveControls pkg={pkg} observation={observation} run={run} busy={busy} />
                    </Td>
                  )}
                </tr>
              ))}
            </tbody>
          </Table>
        ) : (
          <p className={styles.note}>No observations.</p>
        )}
      </div>
    </Panel>
  );
}

export function UatView(props: Props) {
  const { projectId, sessions, capabilities, milestones } = props;
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const run: RunCommand = async (command, success) => {
    if (busy) return false;
    setBusy(true);
    try {
      const result = await mutateUat(projectId, command);
      if (!result.ok) {
        toast.error(result.message);
        return false;
      }
      toast.success(success);
      router.refresh();
      return true;
    } catch {
      toast.error('Could not save. Refresh the page to check the latest status.');
      return false;
    } finally {
      setBusy(false);
    }
  };
  const create = capabilities.write ? (
    <CreatePackageDialog
      projectId={projectId}
      milestones={milestones}
      upload={capabilities.upload}
      run={run}
      trigger={<Button disabled={busy}>Create UAT package</Button>}
    />
  ) : null;
  return (
    <div className={styles.stack}>
      <PageHeader
        headingLevel={2}
        floatingActions
        title="UAT packages"
        description="Prepare acceptance tests, review customer decisions and resolve observations."
        actions={sessions.length > 0 ? create : null}
      />
      {sessions.length === 0 ? (
        <EmptyState headingLevel={3} title="No UAT packages yet" action={create}>
          Prepare a draft package for customer acceptance testing.
        </EmptyState>
      ) : (
        sessions.map((pkg) => (
          <PackagePanel
            key={`${pkg.id}:${pkg.version}`}
            {...props}
            pkg={pkg}
            run={run}
            busy={busy}
          />
        ))
      )}
    </div>
  );
}
