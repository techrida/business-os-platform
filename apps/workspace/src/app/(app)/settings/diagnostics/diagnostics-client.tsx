'use client';

import type { ActivityRecord } from '@bos/contracts';
import { ACTIVITY_KINDS, ACTIVITY_SURFACES } from '@bos/contracts/constants';
import { useEffect, useMemo, useRef, useState } from 'react';

import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button, LinkButton } from '@/components/ui/button';
import { DateTimePicker } from '@/components/ui/date-time-picker';
import { Dialog, DialogClose } from '@/components/ui/dialog';
import { filenameFromDisposition } from '@/components/ui/download-file';
import { EmptyState } from '@/components/ui/empty-state';
import { Field, Input, Select } from '@/components/ui/field';
import { Skeleton } from '@/components/ui/panel';
import { stepUpLoginUrl } from '@/lib/step-up';

import {
  EMPTY_PRIVATE_FILTERS,
  defaultFilters,
  diagnosticsHref,
  formatDuration,
  formatSkew,
  fromKathmanduLocal,
  hasPrivateFilters,
  privateFilterError,
  readSafeFilters,
  toKathmanduLocal,
  toSearchQuery,
  type PrivateFilters,
  type SafeFilters,
} from './_lib/query';
import styles from './diagnostics.module.css';

export interface DiagnosticsAlertView {
  rule: string;
  severity: string;
  surface: string;
  release: string;
  summary: string;
}

interface SearchPayload {
  items: ActivityRecord[];
  nextCursor: string | null;
  truncated: boolean;
  alerts?: DiagnosticsAlertView[];
}

type FailureKind = 'expired' | 'denied' | 'unavailable' | 'invalid';
interface ClientFailure {
  kind: FailureKind;
  message: string;
}

type SearchOutcome =
  | { ok: true; data: SearchPayload }
  | { ok: false; failure: ClientFailure };

const NETWORK_MESSAGE = 'The server could not be reached. Check your connection and try again.';
const UNAVAILABLE_MESSAGE =
  'Diagnostics are unavailable right now. The diagnostics store or access audit may be offline.';
const DENIED_MESSAGE =
  "You don't have permission to use diagnostics. This needs Founder diagnostics permission, explicit operator enrollment and a recent sign-in.";
const EXPIRED_MESSAGE = 'Your recent sign-in has expired. Sign in again to view diagnostics.';

async function readFailure(res: Response): Promise<ClientFailure> {
  let code: string | null = null;
  let message: string | null = null;
  try {
    const body = (await res.json()) as unknown;
    if (typeof body === 'object' && body !== null) {
      const record = body as Record<string, unknown>;
      const error =
        typeof record.error === 'object' && record.error !== null
          ? (record.error as Record<string, unknown>)
          : null;
      if (typeof error?.code === 'string') code = error.code;
      if (typeof error?.message === 'string') message = error.message;
    }
  } catch {
    // A non-JSON refusal keeps the status-only message below.
  }
  if (res.status === 401 && code === 'step_up_required') {
    return { kind: 'expired', message: EXPIRED_MESSAGE };
  }
  if (res.status === 403) return { kind: 'denied', message: DENIED_MESSAGE };
  if (res.status === 400 && code === 'cursor_expired') {
    return {
      kind: 'expired',
      message: 'This page of results expired. Reload from the newest events.',
    };
  }
  if (res.status === 503 || res.status === 502) {
    return { kind: 'unavailable', message: UNAVAILABLE_MESSAGE };
  }
  if (
    message !== null &&
    message.trim() !== '' &&
    message.length <= 240 &&
    !/[<>{}\n]/.test(message)
  ) {
    return { kind: 'invalid', message: message.trim() };
  }
  return { kind: 'unavailable', message: UNAVAILABLE_MESSAGE };
}

async function requestSearch(
  query: ReturnType<typeof toSearchQuery>,
  signal?: AbortSignal,
): Promise<SearchOutcome> {
  let res: Response;
  try {
    res = await fetch('/api/diagnostics/search', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(query),
      credentials: 'same-origin',
      cache: 'no-store',
      ...(signal ? { signal } : {}),
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    return { ok: false, failure: { kind: 'unavailable', message: NETWORK_MESSAGE } };
  }
  if (!res.ok) return { ok: false, failure: await readFailure(res) };
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    return { ok: false, failure: { kind: 'unavailable', message: UNAVAILABLE_MESSAGE } };
  }
  const payload = body as Partial<SearchPayload> | null;
  if (!payload || !Array.isArray(payload.items) || typeof payload.truncated !== 'boolean') {
    return { ok: false, failure: { kind: 'unavailable', message: UNAVAILABLE_MESSAGE } };
  }
  return {
    ok: true,
    data: {
      items: payload.items,
      nextCursor: typeof payload.nextCursor === 'string' ? payload.nextCursor : null,
      truncated: payload.truncated,
      alerts: Array.isArray(payload.alerts) ? payload.alerts : [],
    },
  };
}

async function requestDetail(
  record: ActivityRecord,
  signal?: AbortSignal,
): Promise<{ ok: true; data: ActivityRecord } | { ok: false; failure: ClientFailure }> {
  let res: Response;
  try {
    res = await fetch('/api/diagnostics/detail', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ eventId: record.id, receivedDay: record.receivedDay }),
      credentials: 'same-origin',
      cache: 'no-store',
      ...(signal ? { signal } : {}),
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    return { ok: false, failure: { kind: 'unavailable', message: NETWORK_MESSAGE } };
  }
  if (!res.ok) return { ok: false, failure: await readFailure(res) };
  try {
    const data = (await res.json()) as ActivityRecord;
    if (!data || typeof data !== 'object' || typeof data.id !== 'string') {
      return { ok: false, failure: { kind: 'unavailable', message: UNAVAILABLE_MESSAGE } };
    }
    return { ok: true, data };
  } catch {
    return { ok: false, failure: { kind: 'unavailable', message: UNAVAILABLE_MESSAGE } };
  }
}

function useDebounced<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

function resultTone(result: string): 'success' | 'error' | 'warning' | 'neutral' {
  if (result === 'success') return 'success';
  if (result === 'failure') return 'error';
  if (result === 'unknown') return 'warning';
  return 'neutral';
}

function trustLabel(trusted: boolean): string {
  return trusted ? 'Trusted service fact' : 'Reported by browser';
}

function saveBlob(blob: Blob, name: string): void {
  const href = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = href;
  anchor.download = name;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(href), 30_000);
}

function scalarText(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'string') return value.length > 300 ? `${value.slice(0, 297)}…` : value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return value.map((item) => scalarText(item)).join(', ');
  if (typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>)
      .map(([key, nested]) => `${key}: ${scalarText(nested)}`)
      .join('; ');
  }
  return '—';
}

function detailEntries(detail: Record<string, unknown>): Array<[string, string]> {
  return Object.entries(detail)
    .slice(0, 24)
    .map(([key, value]) => [scalarText(key), scalarText(value)]);
}

export interface DiagnosticsClientProps {
  initialFilters: SafeFilters;
  canExport: boolean;
  canManage: boolean;
  canValues: boolean;
}

export function DiagnosticsClient({
  initialFilters,
  canExport,
  canManage,
  canValues,
}: DiagnosticsClientProps): React.JSX.Element {
  const [filters, setFilters] = useState<SafeFilters>(initialFilters);
  const [privateFilters, setPrivateFilters] = useState<PrivateFilters>(EMPTY_PRIVATE_FILTERS);
  const debouncedPrivate = useDebounced(privateFilters, 300);
  const privateError = useMemo(() => privateFilterError(debouncedPrivate), [debouncedPrivate]);

  const [items, setItems] = useState<ActivityRecord[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [alerts, setAlerts] = useState<DiagnosticsAlertView[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [outcomeFailure, setOutcomeFailure] = useState<ClientFailure | null>(null);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);

  const [selected, setSelected] = useState<ActivityRecord | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const openerRef = useRef<HTMLElement | null>(null);

  const [exporting, setExporting] = useState(false);
  const [exportMessage, setExportMessage] = useState<{ tone: 'error' | 'success'; text: string } | null>(
    null,
  );

  // Safe facets only in the address bar; private identifiers stay in component state and POST bodies.
  useEffect(() => {
    window.history.replaceState(null, '', diagnosticsHref(filters));
  }, [filters]);

  useEffect(() => {
    const onPop = () => {
      setFilters(readSafeFilters(Object.fromEntries(new URLSearchParams(window.location.search))));
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const queryKey = useMemo(() => {
    if (privateError !== null) return `invalid:${privateError}`;
    return JSON.stringify(toSearchQuery(filters, debouncedPrivate));
  }, [filters, debouncedPrivate, privateError]);

  useEffect(() => {
    if (privateError !== null) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setLoading(false);
      setOutcomeFailure({ kind: 'invalid', message: privateError });
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setOutcomeFailure(null);
    setNextCursor(null);
    setTruncated(false);
    const query = toSearchQuery(filters, debouncedPrivate);

    void requestSearch(query, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        if (!result.ok) {
          setItems([]);
          setAlerts([]);
          setNextCursor(null);
          setTruncated(false);
          setOutcomeFailure(result.failure);
          setLoadedOnce(true);
          setLoading(false);
          return;
        }
        setItems(result.data.items);
        setNextCursor(result.data.nextCursor);
        setTruncated(result.data.truncated);
        setAlerts(result.data.alerts ?? []);
        setOutcomeFailure(null);
        setLoadedOnce(true);
        setLoading(false);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setOutcomeFailure({ kind: 'unavailable', message: UNAVAILABLE_MESSAGE });
        setLoading(false);
      });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- queryKey encodes the filters and private refs
  }, [queryKey, reloadNonce]);

  async function loadOlder(): Promise<void> {
    if (nextCursor === null || loadingMore) return;
    setLoadingMore(true);
    try {
      const result = await requestSearch(toSearchQuery(filters, debouncedPrivate, nextCursor));
      if (!result.ok) {
        setOutcomeFailure(result.failure);
        return;
      }
      setItems((current) => [...current, ...result.data.items]);
      setNextCursor(result.data.nextCursor);
      setTruncated(result.data.truncated);
      setAlerts(result.data.alerts ?? alerts);
      setOutcomeFailure(null);
    } finally {
      setLoadingMore(false);
    }
  }

  async function exportFile(): Promise<void> {
    if (exporting) return;
    if (privateError !== null) {
      setExportMessage({ tone: 'error', text: privateError });
      return;
    }
    setExporting(true);
    setExportMessage(null);
    try {
      let res: Response;
      try {
        res = await fetch('/api/diagnostics/export', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(toSearchQuery(filters, debouncedPrivate, undefined, 100)),
          credentials: 'same-origin',
          cache: 'no-store',
        });
      } catch {
        setExportMessage({ tone: 'error', text: NETWORK_MESSAGE });
        return;
      }
      if (!res.ok) {
        const failure = await readFailure(res);
        if (failure.kind === 'expired') {
          setOutcomeFailure(failure);
        }
        setExportMessage({ tone: 'error', text: failure.message });
        return;
      }
      let blob: Blob;
      try {
        blob = await res.blob();
      } catch {
        setExportMessage({ tone: 'error', text: NETWORK_MESSAGE });
        return;
      }
      saveBlob(
        blob,
        filenameFromDisposition(res.headers.get('content-disposition')) ??
          'diagnostics-export.jsonl',
      );
      setExportMessage({ tone: 'success', text: 'Export downloaded.' });
    } finally {
      setExporting(false);
    }
  }

  const hasActiveFilters =
    filters.surface !== undefined ||
    filters.release !== undefined ||
    filters.kind !== undefined ||
    filters.route !== undefined ||
    filters.result !== 'failure' ||
    hasPrivateFilters(privateFilters);
  const stepUpReturn = diagnosticsHref(filters);

  function openDetail(record: ActivityRecord, opener: HTMLElement | null): void {
    openerRef.current = opener;
    setSelected(record);
    setDetailOpen(true);
  }

  const retryButton = (
    <Button
      variant="secondary"
      size="small"
      onClick={() => {
        setReloadNonce((n) => n + 1);
      }}
    >
      Try again
    </Button>
  );

  let content: React.JSX.Element;
  if (loading) {
    content = (
      <div className={styles.loadingRows} aria-busy="true">
        <p className={styles.notice} role="status">
          Loading diagnostics events
        </p>
        <Skeleton height={72} />
        <Skeleton height={72} />
        <Skeleton height={72} />
      </div>
    );
  } else if (outcomeFailure !== null) {
    if (outcomeFailure.kind === 'expired') {
      content = (
        <Alert
          tone="warning"
          role="alert"
          title="Sign in again to view diagnostics"
          actions={
            <LinkButton
              href={stepUpLoginUrl(stepUpReturn)}
              native
              variant="secondary"
              size="small"
            >
              Sign in again
            </LinkButton>
          }
        >
          {outcomeFailure.message}
        </Alert>
      );
    } else if (outcomeFailure.kind === 'denied') {
      content = (
        <Alert tone="error" role="alert" title="You don't have access to diagnostics">
          {outcomeFailure.message}
        </Alert>
      );
    } else if (outcomeFailure.kind === 'invalid') {
      content = (
        <Alert tone="warning" role="alert" title="Check the exact reference">
          {outcomeFailure.message}
        </Alert>
      );
    } else {
      content = (
        <Alert tone="error" role="alert" title="Diagnostics are unavailable" actions={retryButton}>
          {outcomeFailure.message}
        </Alert>
      );
    }
  } else if (loadedOnce && items.length === 0) {
    content = (
      <EmptyState
        icon="shield-check"
        headingLevel={2}
        title={hasActiveFilters ? 'No events match these filters' : 'Nothing recorded in this window'}
        action={
          hasActiveFilters ? (
            <Button
              variant="tertiary"
              size="small"
              onClick={() => {
                setFilters(defaultFilters(Date.now()));
                setPrivateFilters(EMPTY_PRIVATE_FILTERS);
              }}
            >
              Clear filters
            </Button>
          ) : undefined
        }
      >
        {hasActiveFilters
          ? 'Widen the time range or clear an exact reference to see more events.'
          : 'Events appear here only while diagnostics intake is active and a tester has opted in.'}
      </EmptyState>
    );
  } else {
    content = (
      <>
        {truncated || nextCursor !== null ? (
          <p className={styles.notice} role="status">
            Showing {items.length} event{items.length === 1 ? '' : 's'} in server-receipt order. More
            older events exist.
          </p>
        ) : null}
        <ul className={styles.list} aria-label="Diagnostics events, newest first">
          {items.map((record) => (
            <li key={record.id} className={styles.listItem}>
              <div className={styles.listMain}>
                <span className={styles.listTitle}>
                  {record.route} · {record.kind}.{record.stage}
                </span>
                <span className={styles.listMeta}>
                  {record.receivedAt} · {record.service}/{record.surface} · build{' '}
                  {record.build}
                  {record.seq !== null ? ` · seq ${record.seq}` : ''}
                  {record.durationMs !== null ? ` · ${formatDuration(record.durationMs)}` : ''}
                  {record.trusted ? ' · trusted' : ' · reported'}
                </span>
              </div>
              <div className={styles.listBadges}>
                <Badge tone={resultTone(record.result)}>{record.result}</Badge>
                <Button
                  variant="secondary"
                  size="small"
                  aria-label={`View event ${record.seq ?? record.id}`}
                  onClick={(event) => openDetail(record, event.currentTarget)}
                >
                  View details
                </Button>
              </div>
            </li>
          ))}
        </ul>
        <div className={styles.pager}>
          {nextCursor !== null ? (
            <Button
              variant="secondary"
              size="small"
              disabled={loadingMore}
              aria-busy={loadingMore || undefined}
              onClick={() => void loadOlder()}
            >
              {loadingMore ? 'Loading older events' : 'Load older events'}
            </Button>
          ) : null}
        </div>
      </>
    );
  }

  return (
    <div className={styles.column}>
      <Alert tone="info" title="Restricted, default-off diagnostics">
        Event metadata is kept for up to 7 days and opted-in business values for up to 24 hours in the
        isolated <code>bos_diag</code> database. Business values require the values permission and a
        recent sign-in; raw headers and secrets are never shown.
      </Alert>

      {alerts.length > 0 ? (
        <Alert
          tone={alerts.some((alert) => alert.severity === 'critical') ? 'error' : 'warning'}
          title="Active diagnostics alerts"
        >
          <ul className={styles.alerts}>
            {alerts.map((alert) => (
              <li key={`${alert.rule}:${alert.surface}:${alert.release}`}>
                <strong>{alert.rule}</strong> ({alert.severity}, {alert.surface}, {alert.release}):{' '}
                {alert.summary}
              </li>
            ))}
          </ul>
        </Alert>
      ) : null}

      <section className={styles.filters} aria-label="Diagnostics filters">
        <div className={styles.filterGrid}>
          <Field label="From (Nepal time)">
            {(control) => (
              <DateTimePicker
                {...control}
                name="from"
                showBs={false}
                value={toKathmanduLocal(filters.fromMs)}
                onChange={(value) => {
                  const ms = fromKathmanduLocal(value);
                  if (ms !== null) setFilters((current) => ({ ...current, fromMs: ms }));
                }}
              />
            )}
          </Field>
          <Field label="To (Nepal time)">
            {(control) => (
              <DateTimePicker
                {...control}
                name="to"
                showBs={false}
                value={toKathmanduLocal(filters.toMs)}
                onChange={(value) => {
                  const ms = fromKathmanduLocal(value);
                  if (ms !== null) setFilters((current) => ({ ...current, toMs: ms }));
                }}
              />
            )}
          </Field>
          <Field label="Surface">
            {(control) => (
              <Select
                {...control}
                name="surface"
                value={filters.surface ?? ''}
                onChange={(event) => {
                  const value = event.target.value;
                  setFilters((current) => {
                    const next = { ...current };
                    if (value === '') delete next.surface;
                    else next.surface = value as NonNullable<SafeFilters['surface']>;
                    return next;
                  });
                }}
              >
                <option value="">All surfaces</option>
                {ACTIVITY_SURFACES.map((surface) => (
                  <option key={surface} value={surface}>
                    {surface}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Result">
            {(control) => (
              <Select
                {...control}
                name="result"
                value={filters.result ?? 'all'}
                onChange={(event) => {
                  const value = event.target.value;
                  setFilters((current) => {
                    const next = { ...current };
                    if (value === 'all') delete next.result;
                    else next.result = value as NonNullable<SafeFilters['result']>;
                    return next;
                  });
                }}
              >
                <option value="failure">Failure</option>
                <option value="success">Success</option>
                <option value="unknown">Unknown</option>
                <option value="info">Info</option>
                <option value="all">All results</option>
              </Select>
            )}
          </Field>
          <Field label="Event kind">
            {(control) => (
              <Select
                {...control}
                name="kind"
                value={filters.kind ?? ''}
                onChange={(event) => {
                  const value = event.target.value;
                  setFilters((current) => {
                    const next = { ...current };
                    if (value === '') delete next.kind;
                    else next.kind = value as NonNullable<SafeFilters['kind']>;
                    return next;
                  });
                }}
              >
                <option value="">All events</option>
                {ACTIVITY_KINDS.map((kind) => (
                  <option key={kind} value={kind}>
                    {kind}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Route code">
            {(control) => (
              <Input
                {...control}
                name="route"
                value={filters.route ?? ''}
                maxLength={64}
                placeholder="e.g. workspace.leads.new"
                onChange={(event) => {
                  const value = event.target.value.trim();
                  setFilters((current) => {
                    const next = { ...current };
                    if (value === '') delete next.route;
                    else next.route = value;
                    return next;
                  });
                }}
              />
            )}
          </Field>
          <Field label="Release / build">
            {(control) => (
              <Input
                {...control}
                name="release"
                value={filters.release ?? ''}
                maxLength={64}
                placeholder="e.g. v0.8.11"
                onChange={(event) => {
                  const value = event.target.value.trim();
                  setFilters((current) => {
                    const next = { ...current };
                    if (value === '') delete next.release;
                    else next.release = value;
                    return next;
                  });
                }}
              />
            )}
          </Field>
        </div>

        <div className={styles.filterActions}>
          <Button
            variant="secondary"
            size="small"
            onClick={() => {
              setFilters(defaultFilters(Date.now()));
              setPrivateFilters(EMPTY_PRIVATE_FILTERS);
              setExportMessage(null);
            }}
          >
            Last hour failures
          </Button>
          <Button
            variant="tertiary"
            size="small"
            onClick={() => {
              setFilters(() => {
                const now = Date.now();
                return { ...defaultFilters(now), fromMs: now - 86_400_000 };
              });
            }}
          >
            Last 24 hours
          </Button>
          {canExport ? (
            <Button
              variant="secondary"
              size="small"
              disabled={
                exporting ||
                outcomeFailure?.kind === 'denied' ||
                outcomeFailure?.kind === 'unavailable'
              }
              aria-busy={exporting || undefined}
              onClick={() => void exportFile()}
            >
              {exporting ? 'Exporting' : 'Export JSONL'}
            </Button>
          ) : null}
          <Button
            variant="tertiary"
            size="small"
            onClick={() => {
              setFilters(defaultFilters(Date.now()));
              setPrivateFilters(EMPTY_PRIVATE_FILTERS);
            }}
          >
            Clear filters
          </Button>
          {!canValues ? (
            <span className={styles.notice}>
              Business values need the diagnostics values permission.
            </span>
          ) : null}
          {canManage ? (
            <span className={styles.notice}>
              Policy changes and emergency disable need the diagnostics manage permission.
            </span>
          ) : null}
        </div>

        {exportMessage !== null ? (
          <Alert
            tone={exportMessage.tone === 'error' ? 'error' : 'success'}
            role={exportMessage.tone === 'error' ? 'alert' : 'status'}
            className={styles.exportError}
          >
            {exportMessage.text}
          </Alert>
        ) : null}

        <div>
          <p className={styles.privateLegend}>
            Exact references are private: they are sent only in the request body for this search and
            never added to the address bar.
          </p>
          <div className={styles.privateGrid}>
            {(
              [
                ['actorId', 'Actor id'],
                ['sessionAlias', 'Session alias'],
                ['tabId', 'Tab id'],
                ['partyId', 'Party id'],
                ['actionId', 'Action id'],
                ['traceId', 'Trace id'],
                ['requestId', 'Request id'],
              ] as const
            ).map(([key, label]) => (
              <Field key={key} label={label}>
                {(control) => (
                  <Input
                    {...control}
                    name={key}
                    value={privateFilters[key]}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(event) => {
                      const value = event.target.value;
                      setPrivateFilters((current) => ({ ...current, [key]: value }));
                      setExportMessage(null);
                    }}
                  />
                )}
              </Field>
            ))}
          </div>
        </div>
      </section>

      {content}

      {selected !== null ? (
        <DetailDrawer
          record={selected}
          open={detailOpen}
          onOpenChange={(open) => {
            setDetailOpen(open);
          }}
          returnFocus={() => {
            openerRef.current?.focus();
          }}
          stepUpReturn={stepUpReturn}
        />
      ) : null}
    </div>
  );
}

function DetailDrawer({
  record,
  open,
  onOpenChange,
  returnFocus,
  stepUpReturn,
}: {
  record: ActivityRecord;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  returnFocus: () => void;
  stepUpReturn: string;
}): React.JSX.Element {
  const [detail, setDetail] = useState<ActivityRecord | null>(null);
  const [failure, setFailure] = useState<ClientFailure | null>(null);
  const [loading, setLoading] = useState(false);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoading(true);
    setFailure(null);
    setDetail(null);
    void requestDetail(record, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        if (result.ok) {
          setDetail(result.data);
          setFailure(null);
        } else {
          setFailure(result.failure);
        }
        setLoading(false);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setFailure({ kind: 'unavailable', message: UNAVAILABLE_MESSAGE });
        setLoading(false);
      });
    return () => controller.abort();
  }, [open, record, nonce]);

  const shown = detail ?? record;
  const entries = detailEntries(shown.detail ?? {});

  let body: React.JSX.Element;
  if (loading) {
    body = (
      <div className={styles.loadingRows} aria-busy="true">
        <p className={styles.notice} role="status">
          Loading event detail
        </p>
        <Skeleton height={180} />
      </div>
    );
  } else if (failure !== null) {
    if (failure.kind === 'expired') {
      body = (
        <Alert
          tone="warning"
          role="alert"
          title="Sign in again to view event detail"
          actions={
            <LinkButton
              href={stepUpLoginUrl(stepUpReturn)}
              native
              variant="secondary"
              size="small"
            >
              Sign in again
            </LinkButton>
          }
        >
          {failure.message}
        </Alert>
      );
    } else if (failure.kind === 'denied') {
      body = (
        <Alert tone="error" role="alert" title="You don't have access to this event">
          {failure.message}
        </Alert>
      );
    } else {
      body = (
        <Alert
          tone="error"
          role="alert"
          title="Event detail is unavailable"
          actions={
            <Button variant="secondary" size="small" onClick={() => setNonce((n) => n + 1)}>
              Try again
            </Button>
          }
        >
          {failure.message}
        </Alert>
      );
    }
  } else {
    const d = shown;
    body = (
      <>
        <dl className={styles.facts}>
          <dt>Event</dt>
          <dd>
            {d.kind}.{d.stage}
          </dd>
          <dt>Route</dt>
          <dd>{d.route}</dd>
          <dt>Result</dt>
          <dd>
            <Badge tone={resultTone(d.result)}>{d.result}</Badge>
          </dd>
          <dt>Trust</dt>
          <dd>{trustLabel(d.trusted)}</dd>
          <dt>Source</dt>
          <dd>
            {d.service} / {d.surface}
            {d.source !== null ? ` / ${d.source}` : ''}
          </dd>
          <dt>Release</dt>
          <dd>{d.build}</dd>
          <dt>Server receipt</dt>
          <dd>{d.receivedAt}</dd>
          <dt>Reported time</dt>
          <dd>{d.occurredAt}</dd>
          <dt>Clock skew</dt>
          <dd>{formatSkew(d.occurredAt, d.receivedAt)}</dd>
          <dt>Document sequence</dt>
          <dd>{d.seq !== null ? `#${d.seq}` : '—'}</dd>
          <dt>Duration</dt>
          <dd>{formatDuration(d.durationMs)}</dd>
          <dt>Missing spans</dt>
          <dd>
            {d.traceId === null
              ? 'No trace reference was captured'
              : 'Span-level links are not recorded in v1'}
          </dd>
          <dt>Trace id</dt>
          <dd>{d.traceId ?? '—'}</dd>
          <dt>Request id</dt>
          <dd>{d.requestId ?? '—'}</dd>
          <dt>Action id</dt>
          <dd>{d.actionId ?? '—'}</dd>
          <dt>Session alias</dt>
          <dd>{d.sessionAlias ?? '—'}</dd>
          <dt>Tab id</dt>
          <dd>{d.tabId ?? '—'}</dd>
          <dt>Document id</dt>
          <dd>{d.docId ?? '—'}</dd>
          <dt>Event id</dt>
          <dd>{d.id}</dd>
        </dl>
        <section className={styles.detailSection} aria-labelledby="diagnostics-detail-values">
          <h3 id="diagnostics-detail-values" className={styles.detailTitle}>
            Recorded values
          </h3>
          {entries.length === 0 ? (
            <p className={styles.notice}>
              No business values are visible. They require the diagnostics values permission, a
              recent sign-in, an unexpired value row and the tester&apos;s opt-in.
            </p>
          ) : (
            <dl className={styles.detailList}>
              {entries.map(([key, value]) => (
                <div key={key} style={{ display: 'contents' }}>
                  <dt>{key}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
          )}
        </section>
      </>
    );
  }

  return (
    <Dialog
      title="Event detail"
      description={`${record.route} · ${record.kind}.${record.stage}`}
      size="large"
      open={open}
      onOpenChange={onOpenChange}
      onCloseAutoFocus={(event) => {
        event.preventDefault();
        returnFocus();
      }}
      footer={
        <DialogClose asChild>
          <Button variant="secondary">Close</Button>
        </DialogClose>
      }
    >
      {body}
    </Dialog>
  );
}
