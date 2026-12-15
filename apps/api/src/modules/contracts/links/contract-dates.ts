import type { AuditService } from '../../../platform/audit/audit.service';
import type { TenantRunner } from '../../../platform/db/tenant-run';
import type { Actor, TxScope } from '../../../platform/db/tx';
import type { DbTransaction } from '../../../platform/db/db.module';
import type { NotifyService } from '../../../platform/notify/notify.service';

export interface ContractDatesDeps {
  tenants: TenantRunner;
  audit: AuditService;
  notify: NotifyService;
}

export interface ContractDatesResult {
  started: number;
  ended: number;
  endNotices: number;
}

/**
 * Where a contract with a signed current version (status draft) or an active one goes on `today`, or null to stay.
 * Pure. Dates are YYYY-MM-DD strings, compared as strings.
 */
export function nextContractStatus(
  contract: {
    status: 'draft' | 'active';
    effectiveFrom: string | null;
    effectiveTo: string | null;
  },
  today: string,
): 'active' | 'expired' | null {
  if (contract.effectiveTo !== null && contract.effectiveTo < today) return 'expired';
  if (
    contract.status === 'draft' &&
    (contract.effectiveFrom === null || contract.effectiveFrom <= today)
  ) {
    return 'active';
  }
  return null;
}

export function applyContractStatus(
  tx: DbTransaction,
  scope: TxScope,
  audit: AuditService,
  input: {
    contractId: string;
    from: 'draft' | 'active';
    to: 'active' | 'expired';
    now: Date;
    meta: Record<string, unknown>;
  },
): Promise<boolean> {
  void tx;
  void scope;
  void audit;
  void input;
  return Promise.reject(new Error('not implemented'));
}

export function runContractDates(
  deps: ContractDatesDeps,
  tenantScope: TxScope,
  actor: Actor,
  now: Date,
): Promise<ContractDatesResult> {
  void deps;
  void tenantScope;
  void actor;
  void now;
  return Promise.reject(new Error('not implemented'));
}
