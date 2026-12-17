// Dry-run payroll test calculation (P7 F28).
import type { TestCalculationBody, TestCalculationDto } from '@bos/contracts';
import { payrollTables, scoped } from '@bos/db';
import { Dec } from '@bos/locale';
import { Inject, Injectable, UnprocessableEntityException } from '@nestjs/common';

import { DB, type Db } from '../../../platform/db/db.module';
import { READ_ONLY, withTx } from '../../../platform/db/tx';
import { FormulaError, calculateComponents, type CalcComponent } from '../formula/evaluator';
import {
  PayrollComponentsService,
  PayrollError,
  assertPayrollConfigWriter,
} from './payroll-components.service';
import { assertFormulaFits } from './payroll-config.rules';
import { PayrollConfigCaller, type PayrollConfigCallerInfo } from './payroll-config.caller';

@Injectable()
export class PayrollTestCalculationService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: PayrollConfigCaller,
    private readonly components: PayrollComponentsService,
  ) {}

  assertWriter(): PayrollConfigCallerInfo {
    return assertPayrollConfigWriter(this.caller);
  }

  async calculate(body: TestCalculationBody): Promise<TestCalculationDto> {
    const { scope, actor } = assertPayrollConfigWriter(this.caller);
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const { components, tables } = await this.components.inForce(tx, scope, body.asOf);
        const keyRows = await tx
          .selectDistinct({ key: payrollTables.key })
          .from(payrollTables)
          .where(scoped(scope).where(payrollTables));
        const tableKeys = new Set(keyRows.map((row) => row.key));
        let target: CalcComponent | undefined;
        let calculationComponents = components;
        try {
          if (body.draftFormula !== undefined) {
            const draft = body.draftFormula;
            const found = components.find((component) => component.id === draft.componentId);
            if (found === undefined) {
              throw new UnprocessableEntityException({
                code: 'unprocessable',
                message: `This component has no version on ${body.asOf}`,
              });
            }
            target = found;
            assertFormulaFits({
              code: found.code,
              calc: found.calc,
              formula: draft.formula,
              params: found.version.params,
              knownCodes: new Set(
                components
                  .filter((component) => component.id !== found.id)
                  .map((component) => component.code),
              ),
              tableKeys,
            });
            calculationComponents = components.map((component) =>
              component.id === found.id
                ? { ...component, version: { ...component.version, formula: draft.formula } }
                : component,
            );
          }
          const amounts = new Map(
            body.amounts.map((entry) => [entry.componentId, new Dec(entry.amount)]),
          );
          const result = calculateComponents({
            components: calculationComponents,
            tables,
            amounts,
            inputs: body.inputs,
            dimension: {},
          });
          return {
            lines: result.lines.map((line) => ({
              componentId: line.componentId,
              code: line.code,
              kind: line.kind,
              amount: line.amount.toFixed(2),
              inputs: line.inputs,
            })),
            gross: result.gross.toFixed(2),
            deductions: result.deductions.toFixed(2),
            net: result.net.toFixed(2),
            usesExample: result.usesExample,
          };
        } catch (error) {
          if (error instanceof FormulaError) {
            throw new PayrollError('payroll_formula_invalid', error.message, {
              position: String(error.position),
              message: error.message,
              code: error.componentCode ?? target?.code ?? '',
            });
          }
          throw error;
        }
      },
      READ_ONLY,
    );
  }
}
