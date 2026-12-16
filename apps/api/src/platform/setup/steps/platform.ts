import { departments, fxRates, numberSeries, scoped, taxCodes, workflowDefinitions } from '@bos/db';
import { kathmanduDateString } from '@bos/locale';
import { and, eq, gt, inArray, isNotNull, isNull, lte, or } from 'drizzle-orm';

import { readSettingAt } from '../../settings/tenant-wide-settings';
import type { SetupStep } from '../setup-step';

export const PLATFORM_SETUP_STEPS: readonly SetupStep[] = [
  {
    key: 'company-profile',
    label: 'Company profile and logo',
    href: '/settings/company',
    order: 10,
    async isDone(tx, scope) {
      const p = await readSettingAt(tx, scope, 'entity.profile');
      const a = await readSettingAt(tx, scope, 'entity.address');
      const name = p.value.displayName ?? null;
      const logo = p.value.logoDocumentId ?? null;
      return name !== null && name.trim() !== '' && logo !== null && a.value !== null;
    },
  },
  {
    key: 'currencies',
    label: 'Currencies and exchange rates',
    href: '/settings/currencies',
    order: 20,
    async isDone(tx, scope) {
      const enabled = (await readSettingAt(tx, scope, 'currency.enabled')).value;
      const foreign = enabled.filter((c) => c !== 'NPR');
      if (foreign.length === 0) return true;
      const rows = await tx
        .selectDistinct({ currency: fxRates.currency })
        .from(fxRates)
        .where(
          and(
            eq(fxRates.tenantId, scope.tenantId),
            inArray(fxRates.currency, foreign as ('INR' | 'USD')[]),
          ),
        );
      return foreign.every((c) => rows.some((r) => r.currency === c));
    },
  },
  {
    key: 'tax-codes',
    label: 'Tax codes',
    href: '/settings/tax',
    order: 30,
    async isDone(tx, scope) {
      const today = kathmanduDateString(new Date());
      const rows = await tx
        .select({ id: taxCodes.id })
        .from(taxCodes)
        .where(
          and(
            eq(taxCodes.tenantId, scope.tenantId),
            lte(taxCodes.effectiveFrom, today),
            or(isNull(taxCodes.effectiveTo), gt(taxCodes.effectiveTo, today)),
          ),
        )
        .limit(1);
      return rows.length > 0;
    },
  },
  {
    key: 'numbering',
    label: 'Document numbering',
    href: '/settings/numbering',
    order: 40,
    async isDone(tx, scope) {
      const rows = await tx
        .select({ id: numberSeries.id })
        .from(numberSeries)
        .where(scoped(scope).where(numberSeries))
        .limit(1);
      if (rows.length > 0) return true;
      return (await readSettingAt(tx, scope, 'numbering.memo_prefix')).version !== null;
    },
  },
  {
    key: 'departments',
    label: 'Departments',
    href: '/settings/departments',
    order: 50,
    async isDone(tx, scope) {
      const rows = await tx
        .select({ id: departments.id })
        .from(departments)
        .where(scoped(scope).where(departments, eq(departments.status, 'active')))
        .limit(1);
      return rows.length > 0;
    },
  },
  {
    key: 'workflows',
    label: 'Approval workflows',
    href: '/settings/workflows',
    order: 60,
    async isDone(tx, scope) {
      const rows = await tx
        .select({ id: workflowDefinitions.id })
        .from(workflowDefinitions)
        .where(
          scoped(scope).where(workflowDefinitions, isNotNull(workflowDefinitions.currentVersionId)),
        )
        .limit(1);
      return rows.length > 0;
    },
  },
];
