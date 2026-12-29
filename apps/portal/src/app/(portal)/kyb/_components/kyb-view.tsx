'use client';

import {
  PortalKybResponseSchema,
  portalKybCaseStatusLabel,
  type PortalDisplay,
  type PortalKybChecklistItem,
  type PortalKybDocType,
  type PortalKybDocument,
  type PortalKybResponse,
  type VerificationStatus,
} from '@bos/contracts';
import { useId, useState } from 'react';
import { useRouter } from 'next/navigation';

import { Alert } from '@/components/portal/alert';
import pageStyles from '@/components/portal/page.module.css';
import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { displayFormat } from '@/lib/display';
import { KYB_UPLOAD_ACCEPT, kybFileProblem } from '@/lib/kyb-upload';

import styles from './kyb-view.module.css';

type Tone = 'neutral' | 'info' | 'success' | 'warning' | 'error';

interface Look {
  label: string;
  tone: Tone;
}

const DOC_LABEL: Record<PortalKybDocType, string> = {
  registration_certificate: 'Registration certificate',
  pan_vat_certificate: 'PAN / VAT certificate',
  authorised_signatory_id: 'Authorised signatory ID',
  address_proof: 'Address proof',
  other: 'Other document',
};

const STATUS_TONE: Record<VerificationStatus, Tone> = {
  draft: 'neutral',
  submitted: 'info',
  approved: 'success',
  rejected: 'error',
  expired: 'warning',
  withdrawn: 'neutral',
};

const STATUS_SUMMARY: Record<VerificationStatus, string> = {
  draft: 'Your verification case is open. Upload the documents below for review.',
  submitted: 'Your documents are with our team for review.',
  approved: 'Your company is verified.',
  rejected: 'Some documents were rejected. Upload replacements below.',
  expired: 'Your last verification expired. Contact our team to restart it.',
  withdrawn: 'This verification case was closed.',
};

const STATUS_SUMMARY_NONE = 'Upload the documents below to start your company verification.';

const CHECKLIST_LOOK: Record<PortalKybChecklistItem['status'], Look> = {
  missing: { label: 'Not uploaded', tone: 'neutral' },
  provided: { label: 'Pending verification', tone: 'warning' },
  accepted: { label: 'Verified', tone: 'success' },
  rejected: { label: 'Rejected', tone: 'error' },
};

const SCAN_LOOK: Record<PortalKybDocument['status'], Look> = {
  awaiting_content: { label: 'Uploading', tone: 'info' },
  quarantined: { label: 'Checking file', tone: 'info' },
  clean: { label: 'Ready', tone: 'success' },
  infected: { label: 'Rejected', tone: 'error' },
  rejected: { label: 'Rejected', tone: 'error' },
  scan_failed: { label: 'Check failed', tone: 'warning' },
};

function kathmanduDay(iso: string): string {
  return new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Asia/Kathmandu' });
}

function documentLook(doc: PortalKybDocument): Look {
  if (doc.reviewStatus !== null && doc.reviewStatus !== 'missing') {
    return CHECKLIST_LOOK[doc.reviewStatus];
  }
  return SCAN_LOOK[doc.status];
}

function UploadControl({
  docType,
  label,
  hasDocument,
  busy,
  onUpload,
}: {
  docType: PortalKybDocType;
  label: string;
  hasDocument: boolean;
  busy: boolean;
  onUpload: (file: File) => void;
}) {
  const id = useId();
  const action = hasDocument ? 'Replace' : 'Upload';
  return (
    <label className={styles.uploadAction} aria-disabled={busy || undefined}>
      {busy ? 'Uploading…' : action}
      <input
        id={id}
        className={styles.fileInput}
        type="file"
        accept={KYB_UPLOAD_ACCEPT}
        disabled={busy}
        aria-label={`${action} ${label}`}
        data-doc-type={docType}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.currentTarget.value = '';
          if (file) onUpload(file);
        }}
      />
    </label>
  );
}

export function KybView({
  initialView,
  display,
}: {
  initialView: PortalKybResponse;
  display: PortalDisplay;
}) {
  const router = useRouter();
  const { day } = displayFormat(display);
  const [view, setView] = useState<PortalKybResponse>(initialView);
  const [busyDoc, setBusyDoc] = useState<PortalKybDocType | null>(null);
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'error'; message: string } | null>(
    null,
  );
  const statusLook: Look = {
    label: portalKybCaseStatusLabel(view.status),
    tone: view.status === null ? 'neutral' : STATUS_TONE[view.status],
  };

  async function upload(docType: PortalKybDocType, file: File) {
    const problem = kybFileProblem({ name: file.name, type: file.type, size: file.size });
    if (problem !== null) {
      setFeedback({ tone: 'error', message: problem });
      return;
    }
    setBusyDoc(docType);
    setFeedback(null);
    try {
      const response = await fetch(`/api/kyb/documents?docType=${encodeURIComponent(docType)}`, {
        method: 'POST',
        headers: {
          'content-type': file.type || 'application/octet-stream',
          'x-file-name': encodeURIComponent(file.name),
        },
        body: file,
      });
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        const error =
          typeof body === 'object' && body !== null && 'error' in body
            ? (body as { error?: unknown }).error
            : undefined;
        setFeedback({
          tone: 'error',
          message:
            typeof error === 'string' && error.trim() !== ''
              ? error
              : 'We could not upload that document. Try again.',
        });
        return;
      }
      const wasVerified = view.status === 'approved';
      const reset =
        wasVerified ||
        (typeof body === 'object' &&
          body !== null &&
          (body as { resetForReverification?: unknown }).resetForReverification === true);
      const refreshed = await fetch('/api/kyb', { cache: 'no-store' });
      if (refreshed.ok) {
        const parsed = PortalKybResponseSchema.safeParse(await refreshed.json());
        if (parsed.success) setView(parsed.data);
        else router.refresh();
      } else {
        router.refresh();
      }
      setFeedback({
        tone: 'success',
        message: reset
          ? 'Document uploaded. Your KYB status is now Under review until our team verifies it again.'
          : 'Document uploaded. Our team will verify it.',
      });
    } catch {
      setFeedback({
        tone: 'error',
        message: 'We could not upload that document just now. Check your connection and try again.',
      });
    } finally {
      setBusyDoc(null);
    }
  }

  return (
    <main className={pageStyles.main}>
      <div className={pageStyles.head}>
        <h1 className={pageStyles.title}>KYB</h1>
        <p className={pageStyles.lede}>
          Your company&apos;s verification documents and where each one stands.
        </p>
      </div>
      <div className={styles.stack}>
        {feedback ? (
          <Alert
            tone={feedback.tone}
            role={feedback.tone === 'error' ? 'alert' : 'status'}
            className={pageStyles.confirmation}
          >
            {feedback.message}
          </Alert>
        ) : null}

        <Card as="section" aria-labelledby="kyb-status-heading" className={styles.statusCard}>
          <div className={styles.statusRow}>
            <h2 id="kyb-status-heading" className={styles.statusLabel}>
              Verification status
            </h2>
            <Badge tone={statusLook.tone}>{statusLook.label}</Badge>
          </div>
          <p className={styles.summary}>
            {view.status === null ? STATUS_SUMMARY_NONE : STATUS_SUMMARY[view.status]}
          </p>
          {view.status === 'rejected' && view.decisionNote ? (
            <Alert tone="error" title="Why it was rejected">
              {view.decisionNote}
            </Alert>
          ) : null}
          {view.status === 'approved' ? (
            <Alert tone="warning" role="status">
              Uploading or replacing a document will reset your KYB status to Under review until our
              team verifies it again.
            </Alert>
          ) : null}
        </Card>

        <section aria-labelledby="kyb-checklist-heading" className={styles.section}>
          <h2 id="kyb-checklist-heading" className={styles.sectionTitle}>
            Required documents
          </h2>
          <div className={styles.tableFrame}>
            <table className={styles.table}>
              <caption className={styles.visuallyHidden}>Required KYB documents</caption>
              <thead>
                <tr>
                  <th scope="col">Document</th>
                  <th scope="col">Requirement</th>
                  <th scope="col">Status</th>
                  <th scope="col">File</th>
                  <th scope="col">Action</th>
                </tr>
              </thead>
              <tbody>
                {view.checklist.map((item) => {
                  const label = DOC_LABEL[item.key];
                  const file =
                    item.documentId === null
                      ? undefined
                      : view.documents.find((doc) => doc.documentId === item.documentId);
                  const look = CHECKLIST_LOOK[item.status];
                  return (
                    <tr key={item.key}>
                      <th scope="row">{label}</th>
                      <td>{item.required ? 'Required' : 'Optional'}</td>
                      <td>
                        <Badge tone={look.tone}>{look.label}</Badge>
                        {item.rejectionReason ? (
                          <span className={styles.reason}>{item.rejectionReason}</span>
                        ) : null}
                      </td>
                      <td>
                        {file ? (
                          <span className={styles.fileCell}>
                            <span>{file.filename}</span>
                            <a
                              href={`/api/kyb/documents/${file.documentId}/file`}
                              className={styles.link}
                            >
                              View / Download
                              <span className={styles.visuallyHidden}> {file.filename}</span>
                            </a>
                          </span>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td>
                        <UploadControl
                          docType={item.key}
                          label={label}
                          hasDocument={item.documentId !== null}
                          busy={busyDoc === item.key}
                          onUpload={(selected) => void upload(item.key, selected)}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        <section aria-labelledby="kyb-uploaded-heading" className={styles.section}>
          <h2 id="kyb-uploaded-heading" className={styles.sectionTitle}>
            Uploaded documents
          </h2>
          {view.documents.length === 0 ? (
            <EmptyState title="No documents uploaded yet" icon="file-text">
              Upload the documents above to start your company verification.
            </EmptyState>
          ) : (
            <div className={styles.tableFrame}>
              <table className={styles.table}>
                <caption className={styles.visuallyHidden}>Uploaded KYB documents</caption>
                <thead>
                  <tr>
                    <th scope="col">Document type</th>
                    <th scope="col">File</th>
                    <th scope="col">Uploaded</th>
                    <th scope="col">Status</th>
                    <th scope="col">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {view.documents.map((doc) => {
                    const label = doc.docType === null ? 'Additional file' : DOC_LABEL[doc.docType];
                    const look = documentLook(doc);
                    return (
                      <tr key={doc.documentId}>
                        <th scope="row">{label}</th>
                        <td className={styles.filename}>{doc.filename}</td>
                        <td className={styles.nowrap}>{day(kathmanduDay(doc.uploadedAt))}</td>
                        <td>
                          <Badge tone={look.tone}>{look.label}</Badge>
                          {doc.rejectionReason ? (
                            <span className={styles.reason}>{doc.rejectionReason}</span>
                          ) : null}
                        </td>
                        <td>
                          <div className={styles.rowActions}>
                            <a
                              href={`/api/kyb/documents/${doc.documentId}/file`}
                              className={styles.link}
                            >
                              View / Download
                              <span className={styles.visuallyHidden}> {doc.filename}</span>
                            </a>
                            {doc.docType !== null ? (
                              <UploadControl
                                docType={doc.docType}
                                label={label}
                                hasDocument
                                busy={busyDoc === doc.docType}
                                onUpload={(selected) =>
                                  void upload(doc.docType as PortalKybDocType, selected)
                                }
                              />
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
