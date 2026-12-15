import 'server-only';

import {
  CreateStockIssueBodySchema,
  IssueProjectOptionSchema,
  ListStockIssuesQuerySchema,
  PostStockIssueBodySchema,
  ReverseStockIssueBodySchema,
  StockIssueListItemSchema,
  StockIssueViewSchema,
  StockIssueVersionBodySchema,
  UpdateStockIssueBodySchema,
  type CreateStockIssueBody,
  type IssueProjectOption,
  type PostStockIssueBody,
  type ReverseStockIssueBody,
  type StockIssueListItem,
  type StockIssuePurpose,
  type StockIssueStatus,
  type StockIssueView,
  type StockIssueVersionBody,
  type UpdateStockIssueBody,
} from '@bos/contracts';
import { z } from 'zod';

import { call, callList, jsonInit, listQuery, seg } from './api-procurement';
import type { Session } from './session';

const PATH = '/v1/inventory/issues';

export interface IssueListParams {
  q?: string;
  status?: readonly StockIssueStatus[];
  purpose?: readonly StockIssuePurpose[];
  projectId?: string;
  limit: number;
  offset: number;
}

export function listStockIssues(
  session: Session,
  params: IssueListParams,
): Promise<{ items: StockIssueListItem[]; total: number }> {
  const parsed = ListStockIssuesQuerySchema.parse(params);
  return callList(session, listQuery(PATH, parsed), StockIssueListItemSchema);
}

export function getStockIssue(session: Session, id: string): Promise<StockIssueView> {
  return call(session, PATH + '/' + seg(id), StockIssueViewSchema);
}

export function listIssueProjects(
  session: Session,
  query: { q?: string } = {},
): Promise<IssueProjectOption[]> {
  return call(session, listQuery(PATH + '/projects', query), z.array(IssueProjectOptionSchema));
}

export function createStockIssue(
  session: Session,
  body: CreateStockIssueBody,
  idempotencyKey: string,
): Promise<StockIssueView> {
  return call(
    session,
    PATH,
    StockIssueViewSchema,
    jsonInit('POST', CreateStockIssueBodySchema.parse(body), idempotencyKey),
  );
}

export function updateStockIssue(
  session: Session,
  id: string,
  body: UpdateStockIssueBody,
  idempotencyKey: string,
): Promise<StockIssueView> {
  return call(
    session,
    PATH + '/' + seg(id),
    StockIssueViewSchema,
    jsonInit('PATCH', UpdateStockIssueBodySchema.parse(body), idempotencyKey),
  );
}

export function postStockIssue(
  session: Session,
  id: string,
  body: PostStockIssueBody,
  idempotencyKey: string,
): Promise<StockIssueView> {
  return call(
    session,
    PATH + '/' + seg(id) + '/post',
    StockIssueViewSchema,
    jsonInit('POST', PostStockIssueBodySchema.parse(body), idempotencyKey),
  );
}

export function discardStockIssue(
  session: Session,
  id: string,
  body: StockIssueVersionBody,
  idempotencyKey: string,
): Promise<StockIssueView> {
  return call(
    session,
    PATH + '/' + seg(id) + '/discard',
    StockIssueViewSchema,
    jsonInit('POST', StockIssueVersionBodySchema.parse(body), idempotencyKey),
  );
}

export function reverseStockIssue(
  session: Session,
  id: string,
  body: ReverseStockIssueBody,
  idempotencyKey: string,
): Promise<StockIssueView> {
  return call(
    session,
    PATH + '/' + seg(id) + '/reverse',
    StockIssueViewSchema,
    jsonInit('POST', ReverseStockIssueBodySchema.parse(body), idempotencyKey),
  );
}
