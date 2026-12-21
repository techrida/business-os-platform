import 'reflect-metadata';

import { randomBytes } from 'node:crypto';

import { Test, type TestingModule } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AssetsModule } from './modules/assets/assets.module';
import { AssetDepreciationModule } from './modules/assets/depreciation/asset-depreciation.module';
import { AssetDisposalsModule } from './modules/assets/disposals/asset-disposals.module';
import { BankModule } from './modules/bank/bank.module';
import { BankReconciliationsModule } from './modules/bank/reconciliations/bank-reconciliations.module';
import { BankStatementsModule } from './modules/bank/statements/bank-statements.module';
import { FxModule } from './modules/fx/fx.module';
import { GlAccountsModule } from './modules/gl/accounts/gl-accounts.module';
import { GlBooksModule } from './modules/gl/books/gl-books.module';
import { GlCloseModule } from './modules/gl/close/gl-close.module';
import { GlCloseService } from './modules/gl/close/gl-close.service';
import { InventoryCloseCheck } from './modules/gl/close/inventory.check';
import { GlEngineModule } from './modules/gl/engine/gl-engine.module';
import { GlJournalsModule } from './modules/gl/journals/gl-journals.module';
import { GlLoadersModule } from './modules/gl/loaders/gl-loaders.module';
import { GlManualJournalsModule } from './modules/gl/manual-journals/gl-manual-journals.module';
import { GlOpeningModule } from './modules/gl/opening/gl-opening.module';
import { CloseCheckRegistry } from './modules/gl/periods/close-check.registry';
import { GlPeriodsModule } from './modules/gl/periods/gl-periods.module';
import { GlPeriodsService } from './modules/gl/periods/gl-periods.service';
import { GlReportsModule } from './modules/gl/reports/gl-reports.module';
import { GlRulesModule } from './modules/gl/rules/gl-rules.module';
import { GlStockValuationModule } from './modules/gl/stock-valuation/gl-stock-valuation.module';
import { PayoutAdvanceModule } from './modules/payouts/advance.module';
import { PayablesAgingModule } from './modules/payouts/aging.module';
import { PayoutBatchesModule } from './modules/payouts/batches/payout-batches.module';
import { EmployeePayoutsModule } from './modules/payouts/employee/employee-payouts.module';
import { PayoutsModule } from './modules/payouts/payouts.module';
import { PayrollConfigModule } from './modules/payroll/config/payroll-config.module';
import { PayrollOutputsModule } from './modules/payroll/outputs/payroll-outputs.module';
import { PayslipsModule } from './modules/payroll/payslips/payslips.module';
import { PayrollRunsModule } from './modules/payroll/runs/payroll-runs.module';
import { PayrollSalariesModule } from './modules/payroll/salaries/payroll-salaries.module';
import { TaxReturnsModule } from './modules/tax/returns/tax-returns.module';
import { TdsRegistersModule } from './modules/tax/tds/tds-registers.module';
import { WithholdingCodesModule } from './modules/tax/withholding/withholding-codes.module';

// The 32 Finance modules (F00) are empty until each Finance unit fills its own; this compiles the real AppModule
// (as app.lost-wiring.test.ts does: no init(), no connection, the URLs point at a closed port) and asks for each.
const FINANCE_MODULES: readonly (readonly [string, new (...args: never[]) => object])[] = [
  ['GlAccountsModule', GlAccountsModule],
  ['GlPeriodsModule', GlPeriodsModule],
  ['GlRulesModule', GlRulesModule],
  ['GlEngineModule', GlEngineModule],
  ['GlLoadersModule', GlLoadersModule],
  ['GlStockValuationModule', GlStockValuationModule],
  ['GlBooksModule', GlBooksModule],
  ['GlJournalsModule', GlJournalsModule],
  ['GlReportsModule', GlReportsModule],
  ['GlManualJournalsModule', GlManualJournalsModule],
  ['GlOpeningModule', GlOpeningModule],
  ['GlCloseModule', GlCloseModule],
  ['PayoutsModule', PayoutsModule],
  ['PayablesAgingModule', PayablesAgingModule],
  ['PayoutAdvanceModule', PayoutAdvanceModule],
  ['PayoutBatchesModule', PayoutBatchesModule],
  ['EmployeePayoutsModule', EmployeePayoutsModule],
  ['BankModule', BankModule],
  ['BankStatementsModule', BankStatementsModule],
  ['BankReconciliationsModule', BankReconciliationsModule],
  ['WithholdingCodesModule', WithholdingCodesModule],
  ['TdsRegistersModule', TdsRegistersModule],
  ['TaxReturnsModule', TaxReturnsModule],
  ['FxModule', FxModule],
  ['AssetsModule', AssetsModule],
  ['AssetDepreciationModule', AssetDepreciationModule],
  ['AssetDisposalsModule', AssetDisposalsModule],
  ['PayrollConfigModule', PayrollConfigModule],
  ['PayrollSalariesModule', PayrollSalariesModule],
  ['PayrollRunsModule', PayrollRunsModule],
  ['PayslipsModule', PayslipsModule],
  ['PayrollOutputsModule', PayrollOutputsModule],
];

describe('AppModule: the Finance modules are listed', () => {
  let moduleRef: TestingModule;

  beforeAll(async () => {
    Object.assign(process.env, {
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      DATABASE_URL: 'postgres://nobody:nothing@127.0.0.1:1/none',
      VALKEY_URL: 'redis://127.0.0.1:1',
      GOTENBERG_URL: 'http://127.0.0.1:1',
      FILES_ROOT: 'finance-boot-test-files',
      OIDC_ISSUER: 'http://127.0.0.1:1',
      OIDC_AUDIENCE: 'finance-boot-test',
      OIDC_CLIENT_ID: 'finance-boot-test-client',
      FIELD_ENC_KEYS: `k1:${randomBytes(32).toString('base64')}`,
    });
    const { AppModule } = await import('./app.module');
    moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  }, 60_000);

  afterAll(async () => {
    await moduleRef?.close();
  });

  it.each(FINANCE_MODULES)('loads %s in the API', (_name, Class) => {
    expect(moduleRef.get(Class, { strict: false })).toBeInstanceOf(Class);
  });

  it('installs the close checklist hook and the inventory check', () => {
    const close = moduleRef.get(GlCloseService, { strict: false });
    close.onModuleInit();
    moduleRef.get(InventoryCloseCheck, { strict: false }).onModuleInit();
    const periods = moduleRef.get<GlPeriodsService, { closeHook: unknown }>(GlPeriodsService, {
      strict: false,
    });
    expect(periods.closeHook).toBe(close);
    const registry = moduleRef.get<CloseCheckRegistry, { checks: Map<string, unknown> }>(
      CloseCheckRegistry,
      { strict: false },
    );
    expect(registry.checks.has('inventory')).toBe(true);
  });
});
