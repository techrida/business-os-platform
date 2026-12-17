import 'server-only';

import {
  ReorderAlertViewSchema,
  ReorderRuleViewSchema,
  RaiseReorderPurchaseRequestResultSchema,
  type ListReorderAlertsQuery,
  type ListReorderRulesQuery,
  type PutReorderRuleBody,
  type RaiseReorderPurchaseRequestBody,
  type ReorderAlertView,
  type ReorderRuleView,
  type RaiseReorderPurchaseRequestResult,
} from '@bos/contracts';
import { call, callList, jsonInit, listQuery, seg } from './api-procurement';
import type { Session } from './session';

const RULES = '/v1/inventory/reorder-rules';
const ALERTS = '/v1/inventory/reorder-alerts';

export function listReorderRules(
  session: Session,
  query: Partial<ListReorderRulesQuery>,
): Promise<{ items: ReorderRuleView[]; total: number }> {
  return callList(session, listQuery(RULES, query), ReorderRuleViewSchema);
}

export function putReorderRule(
  session: Session,
  body: PutReorderRuleBody,
  idempotencyKey: string,
): Promise<ReorderRuleView> {
  return call(session, RULES, ReorderRuleViewSchema, jsonInit('PUT', body, idempotencyKey));
}

export function listReorderAlerts(
  session: Session,
  query: Partial<ListReorderAlertsQuery>,
): Promise<{ items: ReorderAlertView[]; total: number }> {
  return callList(session, listQuery(ALERTS, query), ReorderAlertViewSchema);
}

export function raiseReorderPurchaseRequest(
  session: Session,
  alertId: string,
  body: RaiseReorderPurchaseRequestBody,
  idempotencyKey: string,
): Promise<RaiseReorderPurchaseRequestResult> {
  return call(
    session,
    `${ALERTS}/${seg(alertId)}/purchase-request`,
    RaiseReorderPurchaseRequestResultSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}
