// The database backstops of the projects module, answered as the same HTTP errors the API pre-checks give
// (P5-U3 DESIGN section 4 and X4). The service checks first with clear codes; when a concurrent writer gets past a
// pre-check, the trigger or constraint refuses the write and this mapping turns its check_violation (23514),
// unique_violation (23505) or foreign_key_violation (23503) into the same code. An error this file does not know is
// rethrown unchanged.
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
  // A version superseded by one that is not a later, approved revision: another writer moved the budget first.
  project_budgets_supersede_check: {
    status: 409,
    code: 'budget_out_of_date',
    message: 'A later revision of this budget is already in force',
  },
  project_budgets_replacement_check: {
    status: 409,
    code: 'budget_out_of_date',
    message: 'A later revision of this budget is already in force',
  },
  // An approved version whose approval request is not the approved project_budget request for it, at its total.
  project_budgets_approval_check: {
    status: 409,
    code: 'budget_approval_mismatch',
    message: 'The budget does not match the request that approved it',
  },
  project_budgets_approval_amount_check: {
    status: 409,
    code: 'budget_approval_mismatch',
    message: 'The budget does not match the request that approved it',
  },
  project_budget_lines_sum_check: {
    status: 422,
    code: 'budget_lines_mismatch',
    message: 'The budget lines do not add up to its totals',
  },
  project_budget_lines_npr_check: {
    status: 422,
    code: 'budget_lines_mismatch',
    message: 'The budget lines do not add up to its totals',
  },
  // The budget of a line was deleted under the write: answered as a conflict, not a plain 404.
  project_budget_lines_budget_missing_check: {
    status: 409,
    code: 'budget_not_found',
    message: 'The budget of these lines no longer exists',
  },
  // An approved cancellation, budget or UAT waiver request never changes (approval_requests_p5_decision_guard,
  // widened to cancellations in 0226).
  approval_requests_project_cancellation_immutable_check: {
    status: 409,
    code: 'approval_decided',
    message: 'The approval request is already decided',
  },
  approval_requests_project_budget_immutable_check: {
    status: 409,
    code: 'approval_decided',
    message: 'The approval request is already decided',
  },
  approval_requests_uat_waiver_immutable_check: {
    status: 409,
    code: 'approval_decided',
    message: 'The approval request is already decided',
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
  // The deferred waiver trigger (0224): the request is not an approved uat_waiver of an approved waiver of this
  // project bound to it. Same answer as markClosureItemWaived's pre-check.
  project_closure_checklists_waiver_approval_check: {
    status: 422,
    code: 'waiver_not_approved',
    message: 'The waiver request is not an approved UAT waiver',
  },
};

/** foreign_key_violation (23503) constraint -> the API's answer: createManual's customer and contact pre-checks. */
const FOREIGN_KEY_VIOLATIONS: Readonly<Record<string, Mapped>> = {
  projects_customer_fk: {
    status: 422,
    code: 'invalid_customer',
    message: 'The customer does not exist',
  },
  projects_customer_party_fk: {
    status: 422,
    code: 'invalid_customer',
    message: 'The customer does not exist',
  },
  projects_customer_contact_fk: {
    status: 422,
    code: 'invalid_contact',
    message: 'The contact is not one of this customer',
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
    pg?.code === '23514'
      ? CHECK_VIOLATIONS
      : pg?.code === '23505'
        ? UNIQUE_VIOLATIONS
        : pg?.code === '23503'
          ? FOREIGN_KEY_VIOLATIONS
          : undefined;
  const mapped =
    table !== undefined && pg?.constraint !== undefined ? table[pg.constraint] : undefined;
  if (mapped === undefined) throw err;
  const body = { code: mapped.code, message: mapped.message };
  throw mapped.status === 409
    ? new ConflictException(body)
    : new UnprocessableEntityException(body);
}
