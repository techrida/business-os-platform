// The database backstops of the projects module, answered as the same HTTP errors the API pre-checks give
// (P5-U3 DESIGN section 4 and X4). The service checks first with clear codes; when a concurrent writer gets past a
// pre-check, the trigger or constraint refuses the write and this mapping turns its check_violation (23514) or
// unique_violation (23505) into the same code. An error this file does not know is rethrown unchanged.
import { ConflictException, UnprocessableEntityException } from '@nestjs/common';

/** The pg error behind `error` (drizzle may wrap it as `cause`): its SQLSTATE and, when named, the constraint. */
export function projectPgError(error: unknown): { code: string; constraint?: string } | undefined {
  for (
    let e: unknown = error, depth = 0;
    typeof e === 'object' && e !== null && depth < 5;
    depth++
  ) {
    const { code, constraint, cause } = e as {
      code?: unknown;
      constraint?: unknown;
      cause?: unknown;
    };
    if (typeof code === 'string' && code.length === 5) {
      return { code, ...(typeof constraint === 'string' ? { constraint } : {}) };
    }
    e = cause;
  }
  return undefined;
}

interface Mapped {
  status: 409 | 422;
  code: string;
  message: string;
}

/** check_violation (23514) constraint -> the API's answer. */
const CHECK_VIOLATIONS: Readonly<Record<string, Mapped>> = {
  projects_transition_check: {
    status: 409,
    code: 'invalid_transition',
    message: 'The project cannot make this move from its current status',
  },
  projects_activation_check: {
    status: 409,
    code: 'project_budget_not_approved',
    message: 'The project has no approved baseline budget',
  },
  projects_active_budget_check: {
    status: 409,
    code: 'project_budget_not_approved',
    message: 'The project has no approved baseline budget',
  },
  projects_closure_check: {
    status: 409,
    code: 'closure_incomplete',
    message: 'Every closure checklist item must be done or waived first',
  },
  projects_uat_blocker_check: {
    status: 409,
    code: 'uat_blocker_open',
    message: 'A critical UAT observation is still open',
  },
  projects_cancel_approval_check: {
    status: 409,
    code: 'cancellation_not_approved',
    message: 'The project can be cancelled only through an approved cancellation request',
  },
  // A cancelled row without its reason or approval request: the cancellation is not backed by a decision.
  projects_cancelled_check: {
    status: 409,
    code: 'cancellation_not_approved',
    message: 'The project can be cancelled only through an approved cancellation request',
  },
  project_budgets_immutable_check: {
    status: 409,
    code: 'budget_not_editable',
    message: 'An approved budget cannot change',
  },
  project_budgets_revision_immutable_check: {
    status: 409,
    code: 'budget_not_editable',
    message: 'An approved budget cannot change',
  },
  project_budget_lines_immutable_check: {
    status: 409,
    code: 'budget_not_editable',
    message: 'The lines of a submitted or approved budget cannot change',
  },
  project_closure_checklists_completed_check: {
    status: 409,
    code: 'project_completed',
    message: 'The project is completed and its closure checklist cannot change',
  },
  project_closure_checklists_uat_blocker_check: {
    status: 409,
    code: 'uat_blocker_open',
    message: 'A critical UAT observation is still open',
  },
};

/** unique_violation (23505) constraint -> the API's answer (X4). */
const UNIQUE_VIOLATIONS: Readonly<Record<string, Mapped>> = {
  projects_tenant_org_handover_unique: {
    status: 409,
    code: 'handover_not_submitted',
    message: 'The handover already made its project',
  },
  project_handovers_tenant_org_sales_order_unique: {
    status: 409,
    code: 'handover_exists',
    message: 'The sales order already has a handover',
  },
};

/**
 * Throws the HTTP error a known projects constraint stands for, or rethrows `err` unchanged. Never returns, so a
 * catch block may end with `mapProjectDbError(e)`.
 */
export function mapProjectDbError(err: unknown): never {
  const pg = projectPgError(err);
  const table =
    pg?.code === '23514' ? CHECK_VIOLATIONS : pg?.code === '23505' ? UNIQUE_VIOLATIONS : undefined;
  const mapped =
    table !== undefined && pg?.constraint !== undefined ? table[pg.constraint] : undefined;
  if (mapped === undefined) throw err;
  const body = { code: mapped.code, message: mapped.message };
  throw mapped.status === 409
    ? new ConflictException(body)
    : new UnprocessableEntityException(body);
}
