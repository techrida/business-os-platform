import { describe, expect, it } from 'vitest';

import { DOCUMENT_TYPE_OPTIONS } from '@/app/(app)/inbox/inbox-params';

import { ALL_INBOX_TYPES } from './assemble';
import { PLATFORM_INBOX_TYPES } from './platform';

describe('the five Platform approval types have their labels and chips, and the Inbox filter lists them', () => {
  it('declares the five types', () => {
    expect(PLATFORM_INBOX_TYPES).toEqual([
      { documentType: 'project_budget', label: 'Project budget', chip: 'Projects' },
      { documentType: 'change_request', label: 'Change request', chip: 'Projects' },
      { documentType: 'uat_waiver', label: 'UAT waiver', chip: 'Projects' },
      { documentType: 'project_cancellation', label: 'Project cancellation', chip: 'Projects' },
      { documentType: 'timesheet_entry', label: 'Timesheet', chip: 'Timesheets' },
    ]);
  });

  it('puts each of them in ALL_INBOX_TYPES exactly once', () => {
    for (const { documentType } of PLATFORM_INBOX_TYPES) {
      expect(ALL_INBOX_TYPES.filter((t) => t.documentType === documentType)).toHaveLength(1);
    }
    expect(PLATFORM_INBOX_TYPES).toHaveLength(5);
  });

  it('lists them in the Inbox document-type filter', () => {
    expect(DOCUMENT_TYPE_OPTIONS).toContainEqual({
      value: 'project_budget',
      label: 'Project budget',
    });
    expect(DOCUMENT_TYPE_OPTIONS).toContainEqual({ value: 'timesheet_entry', label: 'Timesheet' });
  });
});
