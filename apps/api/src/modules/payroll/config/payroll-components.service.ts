// Payroll components: errors, access checks and service (P7 F28; methods filled in Step 9).
import type {
  CreateComponentVersionBody,
  CreatePayrollComponentBody,
  PayrollComponentDto,
  UpdatePayrollComponentBody,
} from '@bos/contracts';
import { ForbiddenException, HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';

import { AuditService } from '../../../platform/audit/audit.service';
import { can } from '../../../platform/authz/can';
import { DB, type Db } from '../../../platform/db/db.module';
import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import type { CalcComponent, CalcTable } from '../formula/evaluator';
import { PayrollConfigCaller, type PayrollConfigCallerInfo } from './payroll-config.caller';
import { PayrollLockedCheck } from './payroll-locked-check';

export const PAYROLL_ERROR_CODES = {
  payroll_component_code_taken: HttpStatus.CONFLICT,
  payroll_version_overlaps_locked_run: HttpStatus.CONFLICT,
  payroll_formula_invalid: HttpStatus.UNPROCESSABLE_ENTITY,
  payroll_table_invalid: HttpStatus.UNPROCESSABLE_ENTITY,
} as const;
export type PayrollErrorCode = keyof typeof PAYROLL_ERROR_CODES;

export class PayrollError extends HttpException {
  constructor(
    readonly code: PayrollErrorCode,
    message: string,
    readonly details?: Record<string, string>,
  ) {
    super({ code, message, ...(details ? { details } : {}) }, PAYROLL_ERROR_CODES[code]);
  }
}

const forbidden = (reason: 'no_permission' | 'inactive_user') =>
  new ForbiddenException({ code: 'forbidden', message: 'Forbidden', reason });

const READ_PERMISSIONS = ['payroll.config.write', 'payroll.run.read'] as const;

/** 403 unless active staff holding payroll.config.write or payroll.run.read. */
export function assertPayrollConfigReader(caller: PayrollConfigCaller): PayrollConfigCallerInfo {
  const info = caller.current();
  const { principal } = info;
  if (principal.orgKind !== 'staff') throw forbidden('no_permission');
  if (principal.status !== 'active') throw forbidden('inactive_user');
  if (!READ_PERMISSIONS.some((permission) => can(principal, permission).allowed)) {
    throw forbidden('no_permission');
  }
  return info;
}

/** 403 unless active staff holding payroll.config.write. */
export function assertPayrollConfigWriter(caller: PayrollConfigCaller): PayrollConfigCallerInfo {
  const info = caller.current();
  const { principal } = info;
  if (principal.orgKind !== 'staff') throw forbidden('no_permission');
  if (principal.status !== 'active') throw forbidden('inactive_user');
  if (!can(principal, 'payroll.config.write').allowed) throw forbidden('no_permission');
  return info;
}

@Injectable()
export class PayrollComponentsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: PayrollConfigCaller,
    private readonly audit: AuditService,
    private readonly locked: PayrollLockedCheck,
  ) {}

  assertReader(): PayrollConfigCallerInfo {
    return assertPayrollConfigReader(this.caller);
  }

  assertWriter(): PayrollConfigCallerInfo {
    return assertPayrollConfigWriter(this.caller);
  }

  list(): Promise<PayrollComponentDto[]> {
    throw new Error('not implemented');
  }

  create(_body: CreatePayrollComponentBody, _key: string): Promise<PayrollComponentDto> {
    throw new Error('not implemented');
  }

  update(
    _id: string,
    _body: UpdatePayrollComponentBody,
    _key: string,
  ): Promise<PayrollComponentDto> {
    throw new Error('not implemented');
  }

  addVersion(
    _id: string,
    _body: CreateComponentVersionBody,
    _key: string,
  ): Promise<PayrollComponentDto> {
    throw new Error('not implemented');
  }

  /** Active components with the version in force on asOf (components with none are left out), and the tables in force. For the test calculation and F30. */
  inForce(
    _tx: DbTransaction,
    _scope: TxScope,
    _asOf: string,
  ): Promise<{ components: CalcComponent[]; tables: CalcTable[] }> {
    throw new Error('not implemented');
  }
}
