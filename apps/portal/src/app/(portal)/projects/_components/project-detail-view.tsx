'use client';

import type {
  PortalChangeRequest,
  PortalDisplay,
  PortalProjectComment,
  PortalProjectMilestone,
  PortalProjectSummary,
  PortalSharedDocument,
  PortalUatSession,
} from '@bos/contracts';
import Link from 'next/link';
import { useId, useState, type KeyboardEvent } from 'react';

import { Alert } from '@/components/portal/alert';
import page from '@/components/portal/page.module.css';
import { Button } from '@/components/ui/button';

import { ChangeRequests } from './change-requests';
import { PortalToastRegion, usePortalToasts } from './portal-toast';
import { ProjectDiscussion } from './project-discussion';
import { ProjectFiles } from './project-files';
import { ProjectMilestones } from './project-milestones';
import { ProjectFacts, ProjectStatusBadge } from './project-summary';
import { UatSection } from './uat-section';
import s from './project.module.css';

type Props = {
  project: PortalProjectSummary;
  milestones: PortalProjectMilestone[];
  documents: PortalSharedDocument[];
  comments: PortalProjectComment[];
  requests: PortalChangeRequest[];
  sessions: PortalUatSession[];
  display: PortalDisplay;
  /** Null when the permission lookup failed: the page is read-only and says so. */
  capabilities: ProjectCapabilities | null;
};

export type ProjectCapabilities = {
  canSignOff: boolean;
  canApproveCr: boolean;
  canSubmitCr: boolean;
  canUpload: boolean;
  canComment: boolean;
};

const READ_ONLY: ProjectCapabilities = {
  canSignOff: false,
  canApproveCr: false,
  canSubmitCr: false,
  canUpload: false,
  canComment: false,
};

const sections = ['Milestones', 'Files', 'Change requests', 'UAT', 'Discussion'] as const;

function useProjectList<T extends { id: string }>(initial: T[], version?: (row: T) => number) {
  const [source, setSource] = useState(initial);
  const [items, setItems] = useState(initial);
  if (source !== initial) {
    setSource(initial);
    const local = new Map(items.map((row) => [row.id, row]));
    setItems(
      version
        ? initial.map((row) => {
            const saved = local.get(row.id);
            return saved && version(saved) > version(row) ? saved : row;
          })
        : initial,
    );
  }
  function update(item: T) {
    setItems((current) =>
      current.some((row) => row.id === item.id)
        ? current.map((row) => (row.id === item.id ? item : row))
        : [item, ...current],
    );
  }
  return [items, update] as const;
}

export function ProjectDetailView({ project, display, capabilities: loaded, ...data }: Props) {
  const capabilities = loaded ?? READ_ONLY;
  const [milestones, updateMilestone] = useProjectList(data.milestones);
  const [documents, updateDocument] = useProjectList(data.documents);
  const [comments, updateComment] = useProjectList(data.comments);
  const [requests, updateRequest] = useProjectList(data.requests, (row) => row.version);
  const [sessions, updateSession] = useProjectList(data.sessions, (row) => row.version);
  const completed = project.status === 'completed';
  const counts = [
    milestones.length,
    documents.length,
    requests.length,
    sessions.length,
    comments.length,
  ];
  const [active, setActive] = useState(0);
  const prefix = useId();
  const { toasts, addToast, dismissToast } = usePortalToasts();
  const notify = (message: string) => addToast('success', message);
  const progressPct =
    milestones === data.milestones || !milestones.length
      ? project.progressPct
      : Math.round(
          (100 * milestones.filter((item) => item.status === 'accepted').length) /
            milestones.length,
        );

  function navigate(event: KeyboardEvent, index: number) {
    const next = {
      Home: 0,
      End: sections.length - 1,
      ArrowLeft: (index + sections.length - 1) % sections.length,
      ArrowRight: (index + 1) % sections.length,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    setActive(next);
    const tabs =
      event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    tabs?.[next]?.focus();
  }

  const panels = [
    <ProjectMilestones
      key="milestones"
      projectId={project.id}
      projectName={project.name}
      milestones={milestones}
      display={display}
      completed={completed}
      canSignOff={capabilities.canSignOff}
      onSignedOff={(item) => {
        updateMilestone(item);
        notify('Milestone signed off.');
      }}
    />,
    <ProjectFiles
      key="files"
      projectId={project.id}
      documents={documents}
      display={display}
      canShare={capabilities.canUpload && !completed}
      onShared={(item) => {
        updateDocument(item);
        notify('File shared.');
      }}
    />,
    <ChangeRequests
      key="requests"
      projectId={project.id}
      requests={requests}
      onChange={updateRequest}
      display={display}
      completed={completed}
      canSubmitCr={capabilities.canSubmitCr}
      canApproveCr={capabilities.canApproveCr}
      notify={notify}
    />,
    <UatSection
      key="uat"
      projectId={project.id}
      sessions={sessions}
      onChange={updateSession}
      display={display}
      completed={completed}
      canSignOff={capabilities.canSignOff}
      canObserve={capabilities.canComment}
      notify={notify}
    />,
    <ProjectDiscussion
      key="discussion"
      projectId={project.id}
      comments={comments}
      canComment={capabilities.canComment && !completed}
      onPosted={(item) => {
        updateComment(item);
        notify('Comment posted.');
      }}
    />,
  ];

  return (
    <main className={page.main}>
      <nav className={page.back} aria-label="Breadcrumb">
        <Link href="/projects" prefetch={false}>
          ← Your projects
        </Link>
      </nav>
      <header className={s.stack}>
        <div className={s.inline}>
          <code className={s.code}>{project.code}</code>
          <ProjectStatusBadge status={project.status} />
        </div>
        <h1 className={page.title}>{project.name}</h1>
        <ProjectFacts project={{ ...project, progressPct }} display={display} />
      </header>
      {loaded === null ? (
        <Alert tone="warning" role="status">
          We could not load your permissions, so this page is read-only. Reload the page to try
          again.
        </Alert>
      ) : null}
      <div role="tablist" aria-label="Project sections" className={s.tabs}>
        {sections.map((label, index) => (
          <Button
            key={label}
            id={prefix + '-tab-' + index}
            variant="ghost"
            role="tab"
            aria-selected={active === index}
            aria-controls={prefix + '-panel-' + index}
            tabIndex={active === index ? 0 : -1}
            activity="pt.projects.tab"
            onClick={() => setActive(index)}
            onKeyDown={(event) => navigate(event, index)}
          >
            {label} <span className={s.count}>{counts[index]}</span>
          </Button>
        ))}
      </div>
      {sections.map((label, index) => (
        <div
          key={label}
          id={prefix + '-panel-' + index}
          role="tabpanel"
          aria-labelledby={prefix + '-tab-' + index}
          hidden={index !== active}
          tabIndex={0}
          className={s.panel}
        >
          {index === active && panels[index]}
        </div>
      ))}
      <PortalToastRegion toasts={toasts} onDismiss={dismissToast} />
    </main>
  );
}
