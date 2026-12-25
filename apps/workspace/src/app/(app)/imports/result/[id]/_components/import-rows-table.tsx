'use client';

import type { PartyImportRow } from '@bos/contracts';
import { useMemo, useState } from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { Table, Td, Th } from '@/components/ui/table';

import {
  choiceValue,
  NEAR_MATCH_REASON_LABELS,
  PARTY_TYPE_LABELS,
  RESOLUTION_LABELS,
  STATUS_LABEL,
} from '../../../_lib/import-labels';
import styles from '../../../imports.module.css';
import { resolveImportRowAction } from '../actions';

const TONE = { valid: 'info', created: 'success', duplicate: 'warning', error: 'error' } as const;
const STATUS_RANK = { valid: 0, error: 1, duplicate: 2, created: 3 } as const;

export type ImportSortKey =
  | 'action'
  | 'line'
  | 'name'
  | 'contact_name'
  | 'status'
  | 'problems'
  | 'near_matches'
  | 'party_type'
  | 'contact_title'
  | 'contact_emails'
  | 'contact_email_labels'
  | 'contact_phones'
  | 'contact_phone_labels'
  | 'contact_is_primary'
  | 'contact_country'
  | 'kind'
  | 'vat_registered'
  | 'website'
  | 'industry'
  | 'address_line'
  | 'address_city'
  | 'country'
  | 'default_currency';

export type SortDirection = 'asc' | 'desc';

interface ExtraColumn {
  key: Exclude<
    ImportSortKey,
    'action' | 'line' | 'name' | 'contact_name' | 'status' | 'problems' | 'near_matches'
  >;
  label: string;
}

export const EXTRA_IMPORT_COLUMNS: readonly ExtraColumn[] = [
  { key: 'party_type', label: 'Type' },
  { key: 'contact_title', label: 'Title' },
  { key: 'contact_emails', label: 'Emails' },
  { key: 'contact_email_labels', label: 'Email labels' },
  { key: 'contact_phones', label: 'Phones' },
  { key: 'contact_phone_labels', label: 'Phone labels' },
  { key: 'contact_is_primary', label: 'Primary' },
  { key: 'contact_country', label: 'Contact country' },
  { key: 'kind', label: 'Kind' },
  { key: 'vat_registered', label: 'VAT reg.' },
  { key: 'website', label: 'Website' },
  { key: 'industry', label: 'Industry' },
  { key: 'address_line', label: 'Address' },
  { key: 'address_city', label: 'City' },
  { key: 'country', label: 'Country' },
  { key: 'default_currency', label: 'Currency' },
];

const COLLATOR = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

const COLUMN_LABELS: Record<ImportSortKey, string> = {
  action: 'Action priority',
  line: 'Line',
  name: 'Name / PAN',
  contact_name: 'Contact',
  status: 'Result',
  problems: 'Problems',
  near_matches: 'Near matches / choice',
  party_type: 'Type',
  contact_title: 'Title',
  contact_emails: 'Emails',
  contact_email_labels: 'Email labels',
  contact_phones: 'Phones',
  contact_phone_labels: 'Phone labels',
  contact_is_primary: 'Primary',
  contact_country: 'Contact country',
  kind: 'Kind',
  vat_registered: 'VAT reg.',
  website: 'Website',
  industry: 'Industry',
  address_line: 'Address',
  address_city: 'City',
  country: 'Country',
  default_currency: 'Currency',
};

function normalizeOrgName(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase();
}

function normalizeOrgPan(value: string | null | undefined): string {
  return (value ?? '').replace(/[\s-]+/g, '').toUpperCase();
}

/** Fallback grouping key when a caller/fixture does not supply the server-computed `groupLine`. */
export function orgGroupKey(row: PartyImportRow): string {
  if (row.groupLine !== undefined) return `group:${row.groupLine}`;
  const pan = normalizeOrgPan(row.fields?.pan_vat_no ?? row.pan);
  if (pan !== '') return `pan:${pan}`;
  const name = normalizeOrgName(row.fields?.legal_name ?? row.name);
  if (name !== '') return `name:${name}`;
  return `line:${row.line}`;
}

export interface NearMatchGroupInfo {
  primaryLine: number;
  lines: number[];
  matches: NonNullable<PartyImportRow['nearMatches']>;
  tier: number;
}

/**
 * Maps every valid row belonging to an organization group that has at least one near-match warning
 * to the group's primary line (the first member that carries near matches, using server-computed
 * `groupLine` when present). The primary line shows the union of the group's candidates (deduped
 * by `partyId`) and the single choice control; siblings show "Same organization as line X".
 */
export function buildNearMatchGroups(
  rows: readonly PartyImportRow[],
): Map<number, NearMatchGroupInfo> {
  const membersByKey = new Map<string, PartyImportRow[]>();
  const keysWithNearMatch = new Set<string>();
  for (const row of rows) {
    if (row.status !== 'valid') continue;
    const key = orgGroupKey(row);
    const list = membersByKey.get(key);
    if (list === undefined) membersByKey.set(key, [row]);
    else list.push(row);
    if ((row.nearMatches?.length ?? 0) > 0) keysWithNearMatch.add(key);
  }
  const byLine = new Map<number, NearMatchGroupInfo>();
  for (const key of keysWithNearMatch) {
    const members = membersByKey.get(key);
    if (members === undefined || members.length === 0) continue;
    members.sort((a, b) => a.line - b.line);
    const primaryMember = members.find((member) => (member.nearMatches?.length ?? 0) > 0)!;
    const primaryLine = primaryMember.line;
    const lines = members.map((member) => member.line);
    const seenPartyIds = new Set<string>();
    const matches: NonNullable<PartyImportRow['nearMatches']> = [];
    for (const member of members) {
      for (const match of member.nearMatches ?? []) {
        if (seenPartyIds.has(match.partyId)) continue;
        seenPartyIds.add(match.partyId);
        matches.push(match);
      }
    }
    const hasUnresolved = members.some((member) => member.resolution === undefined);
    const info: NearMatchGroupInfo = {
      primaryLine,
      lines,
      matches,
      tier: hasUnresolved ? 0 : 1,
    };
    for (const line of lines) byLine.set(line, info);
  }
  return byLine;
}

function actionTier(row: PartyImportRow, nearMatchGroups: Map<number, NearMatchGroupInfo>): number {
  if (row.status === 'error') return 2;
  if (row.status === 'duplicate') return 3;
  if (row.status === 'created') return 4;
  const groupInfo = nearMatchGroups.get(row.line);
  if (groupInfo !== undefined) return groupInfo.tier;
  if ((row.nearMatches?.length ?? 0) > 0) return row.resolution === undefined ? 0 : 1;
  if (row.issues.length > 0) return 2;
  return 4;
}

function fieldValue(row: PartyImportRow, key: keyof NonNullable<PartyImportRow['fields']>): string {
  return row.fields?.[key]?.trim() ?? '';
}

function problemsText(row: PartyImportRow): string {
  return row.issues
    .map((issue) => (issue.column === null ? issue.message : `${issue.column}: ${issue.message}`))
    .join('; ');
}

function nearMatchRank(row: PartyImportRow): number {
  const count = row.nearMatches?.length ?? 0;
  if (count === 0) return 0;
  return row.resolution === undefined ? count + 1000 : count;
}

function compareText(a: string, b: string): number {
  const at = a.trim();
  const bt = b.trim();
  if (at === '' && bt !== '') return 1;
  if (at !== '' && bt === '') return -1;
  return COLLATOR.compare(at, bt);
}

/** Pure sorter shared by the client table and unit tests. */
export function sortImportRows(
  rows: readonly PartyImportRow[],
  key: ImportSortKey,
  direction: SortDirection,
  nearMatchGroups: Map<number, NearMatchGroupInfo> = buildNearMatchGroups(rows),
): PartyImportRow[] {
  const sign = direction === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    let diff = 0;
    switch (key) {
      case 'action': {
        diff = actionTier(a, nearMatchGroups) - actionTier(b, nearMatchGroups);
        if (diff === 0) {
          const ga = nearMatchGroups.get(a.line)?.primaryLine ?? a.line;
          const gb = nearMatchGroups.get(b.line)?.primaryLine ?? b.line;
          diff = ga - gb;
        }
        break;
      }
      case 'line':
        diff = a.line - b.line;
        break;
      case 'name':
        diff = compareText(a.name, b.name) || compareText(a.pan ?? '', b.pan ?? '');
        break;
      case 'status':
        diff = STATUS_RANK[a.status] - STATUS_RANK[b.status];
        break;
      case 'problems': {
        const aHas = a.issues.length > 0 ? 1 : 0;
        const bHas = b.issues.length > 0 ? 1 : 0;
        diff = bHas - aHas || compareText(problemsText(a), problemsText(b));
        break;
      }
      case 'near_matches':
        diff =
          nearMatchRank(b) - nearMatchRank(a) ||
          compareText(a.nearMatches?.[0]?.legalName ?? '', b.nearMatches?.[0]?.legalName ?? '');
        break;
      default:
        diff = compareText(fieldValue(a, key), fieldValue(b, key));
        break;
    }
    if (diff !== 0) return diff * sign;
    return a.line - b.line;
  });
}

function SortableTh({
  label,
  sortKey,
  activeKey,
  direction,
  onSort,
  className,
}: {
  label: string;
  sortKey: ImportSortKey;
  activeKey: ImportSortKey;
  direction: SortDirection;
  onSort: (key: ImportSortKey) => void;
  className?: string;
}) {
  const isActive = activeKey === sortKey;
  const ariaSort = isActive ? (direction === 'asc' ? 'ascending' : 'descending') : 'none';
  return (
    <Th aria-sort={ariaSort} className={className}>
      <button type="button" className={styles.sortButton} onClick={() => onSort(sortKey)}>
        <span>{label}</span>
        <Icon
          name="chevron-down"
          size={14}
          className={[
            styles.sortIcon,
            isActive ? styles.sortIconActive : undefined,
            isActive && direction === 'asc' ? styles.sortIconAsc : undefined,
          ]
            .filter(Boolean)
            .join(' ')}
        />
      </button>
    </Th>
  );
}

export function ImportRowsTable({
  batchId,
  rows,
  committed,
  expired,
}: {
  batchId: string;
  rows: readonly PartyImportRow[];
  committed: boolean;
  expired: boolean;
}) {
  const [sort, setSort] = useState<{ key: ImportSortKey; direction: SortDirection }>({
    key: 'action',
    direction: 'asc',
  });

  const nearMatchGroups = useMemo(() => buildNearMatchGroups(rows), [rows]);

  const sortedRows = useMemo(
    () => sortImportRows(rows, sort.key, sort.direction, nearMatchGroups),
    [nearMatchGroups, rows, sort.direction, sort.key],
  );

  function handleSort(key: ImportSortKey) {
    setSort((current) => {
      if (current.key === key) {
        return { key, direction: current.direction === 'asc' ? 'desc' : 'asc' };
      }
      return { key, direction: 'asc' };
    });
  }

  return (
    <div className={styles.tableWrap}>
      <div className={styles.sortBar} aria-live="polite">
        <span className={styles.quiet}>
          Sorted by: <strong>{COLUMN_LABELS[sort.key]}</strong>
          {sort.key === 'action'
            ? ' (near matches, problems, duplicates)'
            : sort.key === 'near_matches' || sort.key === 'problems'
              ? sort.direction === 'asc'
                ? ' (actionable first)'
                : ' (actionable last)'
              : ` (${sort.direction})`}
        </span>
        {sort.key !== 'action' ? (
          <button
            type="button"
            className={styles.resetSortButton}
            onClick={() => setSort({ key: 'action', direction: 'asc' })}
          >
            Reset to action order
          </button>
        ) : null}
      </div>
      <Table caption="Rows of the import" minWidth={2400}>
        <thead>
          <tr>
            <SortableTh
              label="Line"
              sortKey="line"
              activeKey={sort.key}
              direction={sort.direction}
              onSort={handleSort}
            />
            <SortableTh
              label="Name / PAN"
              sortKey="name"
              activeKey={sort.key}
              direction={sort.direction}
              onSort={handleSort}
            />
            <SortableTh
              label="Contact"
              sortKey="contact_name"
              activeKey={sort.key}
              direction={sort.direction}
              onSort={handleSort}
            />
            <SortableTh
              label="Result"
              sortKey="status"
              activeKey={sort.key}
              direction={sort.direction}
              onSort={handleSort}
            />
            <SortableTh
              label="Problems"
              sortKey="problems"
              activeKey={sort.key}
              direction={sort.direction}
              onSort={handleSort}
            />
            <SortableTh
              label="Near matches / choice"
              sortKey="near_matches"
              activeKey={sort.key}
              direction={sort.direction}
              onSort={handleSort}
            />
            {EXTRA_IMPORT_COLUMNS.map((col) => (
              <SortableTh
                key={col.key}
                label={col.label}
                sortKey={col.key}
                activeKey={sort.key}
                direction={sort.direction}
                onSort={handleSort}
              />
            ))}
          </tr>
        </thead>
        <tbody>
          {sortedRows.map((row) => {
            const groupInfo = nearMatchGroups.get(row.line);
            const matches = groupInfo !== undefined ? groupInfo.matches : (row.nearMatches ?? []);
            const isGroupSibling = groupInfo !== undefined && groupInfo.primaryLine !== row.line;
            const savedTarget =
              row.resolution === 'attach' && row.targetPartyId !== undefined
                ? matches.find((match) => match.partyId === row.targetPartyId)
                : undefined;
            const canResolve = !committed && !expired && row.status === 'valid' && !isGroupSibling;
            const contactName = fieldValue(row, 'contact_name');
            return (
              <tr key={row.line}>
                <Td nowrap>{row.line}</Td>
                <Td>
                  <span className={styles.long}>{row.name === '' ? '(no name)' : row.name}</span>
                  <div className={styles.quiet}>{row.pan ?? 'No PAN'}</div>
                </Td>
                <Td className={styles.nowrapCell}>
                  {contactName === '' ? <span className={styles.quiet}>—</span> : contactName}
                </Td>
                <Td>
                  <Badge tone={TONE[row.status]}>{STATUS_LABEL[row.status]}</Badge>
                </Td>
                <Td>
                  {row.issues.length === 0 ? (
                    <span className={styles.quiet}>None</span>
                  ) : (
                    <ul className={styles.issues}>
                      {row.issues.map((issue, index) => (
                        <li key={index} className={styles.long}>
                          {issue.column === null ? '' : `${issue.column.replaceAll('_', ' ')}: `}
                          {issue.message}
                        </li>
                      ))}
                    </ul>
                  )}
                </Td>
                <Td>
                  {isGroupSibling ? (
                    <div className={styles.nearMatches}>
                      <p className={styles.quiet}>
                        Same organization as line {groupInfo.primaryLine}
                      </p>
                      {row.resolution !== undefined ? (
                        <p className={styles.quiet}>
                          Choice saved: {RESOLUTION_LABELS[row.resolution]}
                          {row.resolution === 'attach' && row.targetPartyId !== undefined
                            ? savedTarget === undefined
                              ? ` — ${row.targetPartyId}`
                              : ` — ${savedTarget.legalName} (${savedTarget.code})`
                            : ''}
                        </p>
                      ) : null}
                    </div>
                  ) : matches.length === 0 ? (
                    <span className={styles.quiet}>None</span>
                  ) : (
                    <div className={styles.nearMatches}>
                      <p className={styles.nearWarning}>
                        Possible existing organization (near match):
                      </p>
                      {groupInfo !== undefined && groupInfo.lines.length > 1 ? (
                        <p className={styles.quiet}>
                          Applies to lines {groupInfo.lines.join(', ')}
                        </p>
                      ) : null}
                      <ul className={styles.issues}>
                        {matches.map((match) => (
                          <li key={match.partyId} className={styles.long}>
                            <strong>{match.legalName}</strong> ({match.code}) —{' '}
                            {NEAR_MATCH_REASON_LABELS[match.reason]}. Roles:{' '}
                            {match.roles.map((role) => PARTY_TYPE_LABELS[role]).join(', ')}
                            {match.panVatNo === null ? '' : ` — PAN/VAT ${match.panVatNo}`}
                          </li>
                        ))}
                      </ul>
                      {row.resolution !== undefined ? (
                        <p className={styles.quiet}>
                          Choice saved: {RESOLUTION_LABELS[row.resolution]}
                          {row.resolution === 'attach' && row.targetPartyId !== undefined
                            ? savedTarget === undefined
                              ? ` — ${row.targetPartyId}`
                              : ` — ${savedTarget.legalName} (${savedTarget.code})`
                            : ''}
                        </p>
                      ) : null}
                      {canResolve ? (
                        <form
                          noValidate
                          action={resolveImportRowAction}
                          className={styles.choiceForm}
                        >
                          <input type="hidden" name="id" value={batchId} />
                          <input type="hidden" name="line" value={row.line} />
                          <label htmlFor={`choice-${row.line}`} className={styles.quiet}>
                            Choice for line {row.line}
                          </label>
                          <select
                            id={`choice-${row.line}`}
                            name="choice"
                            defaultValue={choiceValue(row)}
                            className={styles.select}
                          >
                            <option value="new">Create a new organization (new)</option>
                            {matches.map((match) => (
                              <option key={match.partyId} value={`attach:${match.partyId}`}>
                                Attach to {match.legalName} ({match.code}) (attach)
                              </option>
                            ))}
                          </select>
                          <Button type="submit" variant="secondary">
                            Save choice
                          </Button>
                        </form>
                      ) : null}
                    </div>
                  )}
                </Td>
                {EXTRA_IMPORT_COLUMNS.map((col) => {
                  const value = fieldValue(row, col.key);
                  return (
                    <Td key={col.key} className={styles.extraCell}>
                      {value === '' ? <span className={styles.quiet}>—</span> : value}
                    </Td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </Table>
    </div>
  );
}
