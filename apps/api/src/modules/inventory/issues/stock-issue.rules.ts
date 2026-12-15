import type {
  PostingEventV2,
  StockIssuePurpose,
  StockIssueStatus,
  StockIssueView,
} from '@bos/contracts';
import { SUPPLY_STOCK_ISSUE_CONFIRMED, SUPPLY_STOCK_ISSUE_REVERSED } from '@bos/contracts';
import { Dec } from '@bos/money-rules';
import { ConflictException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';

export const STOCK_ISSUE_SERIES = 'ISS';
export const STOCK_ISSUE_AUDIT_ENTITY = 'stock_issues';
export const OPEN_PROJECT_STATUSES = [
  'planned',
  'active',
  'on_hold',
  'awaiting_customer',
  'uat',
] as const;
export const ISSUE_COMPONENT_KEY: Readonly<
  Record<StockIssuePurpose, 'issue_project' | 'issue_internal' | 'issue_fixed_asset'>
> = {
  project: 'issue_project',
  internal_use: 'issue_internal',
  fixed_asset: 'issue_fixed_asset',
};

export function notFound(
  what: 'Issue' | 'Project' | 'Department' | 'Cost centre' | 'Warehouse' | 'Location' | 'Item',
): NotFoundException {
  return new NotFoundException({ code: 'not_found', message: what + ' not found' });
}

export function invalidTransition(message: string): ConflictException {
  return new ConflictException({ code: 'invalid_transition', message });
}

export function unprocessable(message: string): UnprocessableEntityException {
  return new UnprocessableEntityException({ code: 'unprocessable', message });
}

export function overReturn(): UnprocessableEntityException {
  return new UnprocessableEntityException({
    code: 'over_return',
    message: 'The quantity to undo is more than was issued.',
  });
}

export function issueCan(input: {
  status: StockIssueStatus;
  isReversal: boolean;
  undone: boolean;
  mayMove: boolean;
}): StockIssueView['can'] {
  const draft = input.mayMove && input.status === 'draft';
  return {
    edit: draft,
    post: draft,
    discard: draft,
    reverse: input.mayMove && input.status === 'posted' && !input.isReversal && !input.undone,
  };
}

export interface IssueEventInput {
  issueId: string;
  number: string;
  occurredOn: string;
  purpose: StockIssuePurpose;
  projectId: string | null;
  costCenterId: string | null;
  departmentId: string;
  costs: readonly { categoryId: string; costNpr: string }[];
}

export function issueConfirmedEvent(input: IssueEventInput): PostingEventV2 | null {
  const totals = new Map<string, Dec>();
  for (const cost of input.costs) {
    totals.set(cost.categoryId, (totals.get(cost.categoryId) ?? new Dec(0)).plus(cost.costNpr));
  }
  const dims = {
    departmentId: input.departmentId,
    ...(input.costCenterId ? { costCenterId: input.costCenterId } : {}),
    ...(input.purpose === 'project' && input.projectId ? { projectId: input.projectId } : {}),
  };
  const components = [...totals.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([categoryId, total]) => {
      if (total.isZero()) return [];
      const amount = total.toFixed(2);
      return [
        {
          key: ISSUE_COMPONENT_KEY[input.purpose],
          amount,
          amountNpr: amount,
          link: { ownerType: 'catalog_category', ownerId: categoryId },
          dims,
        },
      ];
    });
  if (components.length === 0) return null;
  return {
    eventType: SUPPLY_STOCK_ISSUE_CONFIRMED,
    sourceType: 'stock_issue',
    sourceId: input.issueId,
    accountingDate: input.occurredOn,
    documentDate: input.occurredOn,
    documentNumber: input.number,
    currency: 'NPR',
    fxRate: '1',
    components,
  };
}

export function issueReversedEvent(input: {
  reversalId: string;
  number: string;
  occurredOn: string;
  originalId: string;
}): PostingEventV2 {
  return {
    eventType: SUPPLY_STOCK_ISSUE_REVERSED,
    sourceType: 'stock_issue',
    sourceId: input.reversalId,
    accountingDate: input.occurredOn,
    documentDate: input.occurredOn,
    documentNumber: input.number,
    currency: 'NPR',
    fxRate: '1',
    components: [],
    reverses: {
      sourceType: 'stock_issue',
      sourceId: input.originalId,
      eventType: SUPPLY_STOCK_ISSUE_CONFIRMED,
    },
  };
}
