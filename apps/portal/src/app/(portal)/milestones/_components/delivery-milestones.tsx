'use client';

import type {
  PortalDisplay,
  PortalProjectMilestone,
  PortalProjectSummary,
  PortalSharedDocument,
} from '@bos/contracts';
import Link from 'next/link';
import { use, useState } from 'react';

import { Alert } from '@/components/portal/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Tooltip } from '@/components/ui/tooltip';
import { displayFormat } from '@/lib/display';

import { MilestoneSignoffDialog } from '../../projects/_components/milestone-signoff-dialog';
import { PortalToastRegion, usePortalToasts } from '../../projects/_components/portal-toast';
import { ProjectFilePreviewDialog } from '../../projects/_components/project-file-preview';
import { EvidenceDialog } from './evidence-dialog';
import styles from './delivery-milestones.module.css';

interface Group {
  project: PortalProjectSummary;
  milestones: PortalProjectMilestone[];
  documents: PortalSharedDocument[];
  filesUnavailable: boolean;
}
export interface Delivery {
  groups: Group[];
  /** A project list or milestone read failed, so some projects may be missing. */
  incomplete: boolean;
}
interface Access {
  canSignOff: boolean;
  canUpload: boolean;
  display: PortalDisplay;
}

const statuses = {
  planned: ['Planned', 'neutral'],
  in_progress: ['In progress', 'info'],
  on_hold: ['Paused', 'warning'],
  delivered: ['Ready', 'info'],
  accepted: ['Accepted', 'success'],
  cancelled: ['Cancelled', 'neutral'],
  completed: ['Completed', 'success'],
  pending: ['Pending', 'neutral'],
  rejected: ['Rejected', 'error'],
} as const;

function Status({ value }: { value: keyof typeof statuses }) {
  const [label, tone] = statuses[value];
  return <Badge tone={tone}>{label}</Badge>;
}

function DeliveryProject({
  group,
  canSignOff,
  canUpload,
  display,
  notify,
}: Access & { group: Group; notify: (message: string) => void }) {
  const { project } = group;
  const [milestones, setMilestones] = useState(group.milestones);
  const [progress, setProgress] = useState(project.progressPct);
  const [documents, setDocuments] = useState(group.documents);
  const [signing, setSigning] = useState<PortalProjectMilestone | null>(null);
  const [upload, setUpload] = useState(false);
  const active = project.status !== 'completed';
  function signed(updated: PortalProjectMilestone) {
    const next = milestones.map((m) => (m.id === updated.id ? updated : m));
    setMilestones(next);
    setProgress(
      Math.round((100 * next.filter((m) => m.status === 'accepted').length) / next.length),
    );
    notify('Milestone signed off.');
  }
  return (
    <Card as="article" className={styles.card}>
      <header className={styles.row}>
        <h3>
          <Link href={`/projects/${project.id}`} prefetch={false}>
            {project.code} · {project.name}
          </Link>
        </h3>
        <Status value={project.status} />
        <span>{progress}% complete</span>
      </header>
      <ul className={styles.list}>
        {milestones.map((m) => (
          <li key={m.id} className={styles.milestone}>
            <div className={styles.row}>
              <h4>{m.title}</h4>
              <Status value={m.status} />
              <span className={styles.date}>
                {m.dueDate ? `Due ${displayFormat(display).day(m.dueDate)}` : 'No due date'}
              </span>
              {active &&
                m.requiresCustomerSignOff &&
                m.status !== 'accepted' &&
                m.status !== 'cancelled' &&
                (canSignOff ? (
                  <Button size="small" variant="secondary" onClick={() => setSigning(m)}>
                    Sign off
                  </Button>
                ) : (
                  <Tooltip content="Only a company administrator can sign off milestones.">
                    <span tabIndex={0}>
                      <Button size="small" variant="secondary" disabled>
                        Sign off
                      </Button>
                    </span>
                  </Tooltip>
                ))}
            </div>
            {m.deliverables.length > 0 && (
              <ul className={styles.deliverables} aria-label="Deliverables">
                {m.deliverables.map((d) => (
                  <li key={d.id} className={styles.row}>
                    {d.title}
                    <Status value={d.status} />
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
      <div className={styles.row}>
        <h4>Shared files</h4>
        {active && canUpload && (
          <Button size="small" variant="secondary" onClick={() => setUpload(true)}>
            Upload evidence
          </Button>
        )}
      </div>
      {documents.length ? (
        <ul className={styles.list}>
          {documents.map((d) => {
            const base = `/api/projects/${project.id}/documents/${d.documentId}`;
            return (
              <li key={d.id} className={styles.row}>
                <ProjectFilePreviewDialog
                  name={d.fileName}
                  label={d.fileName}
                  previewUrl={`${base}/preview`}
                  downloadUrl={`${base}/download`}
                />
              </li>
            );
          })}
        </ul>
      ) : (
        <p className={styles.date}>
          {group.filesUnavailable
            ? 'Shared files could not be loaded. Refresh the page to try again.'
            : 'No files shared yet.'}
        </p>
      )}
      {signing && (
        <MilestoneSignoffDialog
          open
          projectId={project.id}
          projectName={project.name}
          milestone={signing}
          onClose={() => setSigning(null)}
          onSignedOff={signed}
        />
      )}
      {upload && (
        <EvidenceDialog
          projectId={project.id}
          projectName={project.name}
          onClose={() => setUpload(false)}
          onPublished={(doc) => {
            setDocuments((current) => [doc, ...current.filter((d) => d.id !== doc.id)]);
            setUpload(false);
            notify('Delivery evidence shared.');
          }}
        />
      )}
    </Card>
  );
}

export function DeliveryMilestones({ groups, ...access }: Access & { groups: Group[] }) {
  const { toasts, addToast, dismissToast } = usePortalToasts();
  return (
    <section className={styles.section}>
      <h2>Project delivery milestones</h2>
      {groups.map((group) => (
        <DeliveryProject
          key={group.project.id}
          group={group}
          {...access}
          notify={(message) => addToast('success', message)}
        />
      ))}
      <PortalToastRegion toasts={toasts} onDismiss={dismissToast} />
    </section>
  );
}

/** Reads the streamed delivery data so the payment schedule never waits for project lookups. */
export function DeliverySection({ delivery, ...access }: Access & { delivery: Promise<Delivery> }) {
  const { groups, incomplete } = use(delivery);
  return (
    <>
      {incomplete && (
        <Alert tone="warning" role="status">
          Some project milestones could not be loaded. Refresh the page to try again.
        </Alert>
      )}
      {groups.length > 0 && <DeliveryMilestones groups={groups} {...access} />}
    </>
  );
}
