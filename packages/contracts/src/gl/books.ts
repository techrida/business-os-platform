// Books lifecycle, rebuild runs, tie-outs, posting exceptions and accountant sign-offs (P7 unit F08).
import { z } from 'zod';

import { limitOffset } from '../list-query.js';
import { DecimalString } from '../money.js';
import { GlAccountRoleKeySchema } from '../posting/account-roles.js';
import {
  AdviserSignoffAreaSchema,
  GlBooksStateSchema,
  LateDatePolicySchema,
} from '../posting/books.js';
import { PostingExceptionCodeSchema, PostingExceptionStatusSchema } from './rules.js';

const ver = z.number().int().min(1);
const instant = z.iso.datetime({ offset: true });

export const POSTING_RUN_KINDS = ['rebuild', 'go_live', 'repost'] as const;
export const PostingRunKindSchema = z.enum(POSTING_RUN_KINDS);
export type PostingRunKind = z.infer<typeof PostingRunKindSchema>;

export const POSTING_RUN_STATUSES = ['running', 'clean', 'not_clean', 'failed'] as const;
export const PostingRunStatusSchema = z.enum(POSTING_RUN_STATUSES);
export type PostingRunStatus = z.infer<typeof PostingRunStatusSchema>;

export const TIE_OUT_KEYS = [
  'T1',
  'T2',
  'T3',
  'T4',
  'T5',
  'T6',
  'T7',
  'T8',
  'T9',
  'T10',
  'T11',
  'T12',
] as const;

/** The words the confirm field of the open dialog must hold. */
export const OPEN_BOOKS_CONFIRM_TEXT = 'OPEN THE BOOKS';

export const GlBooksDtoSchema = z.strictObject({
  state: GlBooksStateSchema,
  currentGeneration: z.number().int(),
  booksStartDate: z.iso.date().nullable(),
  trialStartedAt: instant.nullable(),
  trialStartedBy: z.guid().nullable(),
  openedAt: instant.nullable(),
  openedBy: z.guid().nullable(),
  lateDatePolicy: LateDatePolicySchema,
  roundingToleranceNpr: DecimalString,
  stockValuationStartDate: z.iso.date().nullable(),
  version: z.number().int(),
  /** null while the entity has no books row yet (section 15 choice 6). */
  createdAt: instant.nullable(),
  updatedAt: instant,
  unpostedEvents: z.number().int(),
  openExceptions: z.number().int(),
  runningRunId: z.guid().nullable(),
  missingRoles: z.array(GlAccountRoleKeySchema),
  exampleRows: z.number().int(),
  activeRuleSetId: z.guid().nullable(),
});
export type GlBooksDto = z.infer<typeof GlBooksDtoSchema>;

export const UpdateGlBooksBodySchema = z.strictObject({
  expectedVersion: ver,
  booksStartDate: z.iso.date().nullable().optional(),
  roundingToleranceNpr: DecimalString.optional(),
});
export type UpdateGlBooksBody = z.infer<typeof UpdateGlBooksBodySchema>;

export const OpenBooksBodySchema = z.strictObject({
  expectedVersion: ver,
  confirmText: z.literal(OPEN_BOOKS_CONFIRM_TEXT),
});
export type OpenBooksBody = z.infer<typeof OpenBooksBodySchema>;

export const TieOutDtoSchema = z.strictObject({
  key: z.enum(TIE_OUT_KEYS),
  label: z.string(),
  left: DecimalString,
  right: DecimalString,
  difference: DecimalString,
  explainedBy: z.string().nullable(),
});
export type TieOutDto = z.infer<typeof TieOutDtoSchema>;

export const PostingRunDtoSchema = z.strictObject({
  id: z.guid(),
  kind: PostingRunKindSchema,
  generation: z.number().int(),
  status: PostingRunStatusSchema,
  startedBy: z.guid(),
  startedAt: instant,
  finishedAt: instant.nullable(),
  cutoffCreatedAt: instant.nullable(),
  lastEventId: z.guid().nullable(),
  eventCount: z.number().int(),
  journalCount: z.number().int(),
  exceptionCount: z.number().int(),
  error: z.string().nullable(),
  createdAt: instant,
  updatedAt: instant,
});
export type PostingRunDto = z.infer<typeof PostingRunDtoSchema>;

export const PostingRunDetailDtoSchema = PostingRunDtoSchema.extend({
  report: z.strictObject({ tieOuts: z.array(TieOutDtoSchema) }),
});
export type PostingRunDetailDto = z.infer<typeof PostingRunDetailDtoSchema>;

export const PostingRunQuerySchema = z.strictObject({ export: z.literal('1').optional() });
export type PostingRunQuery = z.infer<typeof PostingRunQuerySchema>;

export const GlExceptionListQuerySchema = z.strictObject({
  status: PostingExceptionStatusSchema.optional(),
  code: PostingExceptionCodeSchema.optional(),
  ...limitOffset({ max: 100, fallback: 25 }),
});
export type GlExceptionListQuery = z.infer<typeof GlExceptionListQuerySchema>;

export const PostingExceptionDtoSchema = z.strictObject({
  id: z.guid(),
  postingEventId: z.guid(),
  generation: z.number().int(),
  code: PostingExceptionCodeSchema,
  detail: z.record(z.string(), z.string()),
  status: PostingExceptionStatusSchema,
  /** Also the expectedVersion of retry and ignore (section 15 choice 4). */
  attempts: z.number().int(),
  resolvedBy: z.guid().nullable(),
  resolvedAt: instant.nullable(),
  reason: z.string().nullable(),
  createdAt: instant,
  updatedAt: instant,
  eventType: z.string(),
  sourceType: z.string(),
  sourceId: z.guid(),
  sourceNumber: z.string().nullable(),
  accountingDate: z.iso.date(),
  reasonText: z.string(),
});
export type PostingExceptionDto = z.infer<typeof PostingExceptionDtoSchema>;

export const IgnoreExceptionBodySchema = z.strictObject({
  expectedVersion: ver,
  reason: z.string().trim().min(1).max(500),
});
export type IgnoreExceptionBody = z.infer<typeof IgnoreExceptionBodySchema>;

export const SignoffCoverSchema = z.strictObject({
  table: z.string().max(60),
  ids: z.array(z.guid()).min(1),
});
export type SignoffCover = z.infer<typeof SignoffCoverSchema>;

export const AdviserSignoffDtoSchema = z.strictObject({
  id: z.guid(),
  area: AdviserSignoffAreaSchema,
  adviserName: z.string(),
  firm: z.string().nullable(),
  signedOn: z.iso.date(),
  documentId: z.guid(),
  covers: z.array(z.strictObject({ table: z.string(), ids: z.array(z.guid()) })),
  note: z.string().nullable(),
  recordedBy: z.guid(),
  createdAt: instant,
});
export type AdviserSignoffDto = z.infer<typeof AdviserSignoffDtoSchema>;

export const RecordSignoffBodySchema = z.strictObject({
  area: AdviserSignoffAreaSchema,
  adviserName: z.string().trim().min(1).max(160),
  firm: z.string().trim().min(1).max(160).optional(),
  signedOn: z.iso.date(),
  documentId: z.guid(),
  covers: z.array(SignoffCoverSchema).min(1),
  note: z.string().trim().min(1).max(1000).optional(),
});
export type RecordSignoffBody = z.infer<typeof RecordSignoffBodySchema>;

export const TieOutQuerySchema = z.strictObject({ asOf: z.iso.date().optional() });
export type TieOutQuery = z.infer<typeof TieOutQuerySchema>;
