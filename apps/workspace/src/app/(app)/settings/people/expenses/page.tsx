import {
  DecimalString,
  type ExpenseAccount,
  type ExpenseCategoryDto,
  type ExpenseLimitDto,
} from '@bos/contracts';
import { Dec } from '@bos/locale';
import type { Metadata } from 'next';

import {
  EXPENSE_LIMIT_BASIS_LABELS,
  EXPENSE_LIMIT_BREACH_LABELS,
  nprText,
} from '@/components/people/labels/expenses';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { Page, PageHeader } from '@/components/ui/page';
import { Panel } from '@/components/ui/panel';
import { Table, Td, Th } from '@/components/ui/table';
import { getSetting, type SettingCurrent } from '@/lib/api-admin';
import { listExpenseAccounts } from '@/lib/api-company-accounts';
import { listDepartments } from '@/lib/api-departments';
import { listExpenseCategories, listExpenseLimits } from '@/lib/api-expenses';

import { BackToSettings } from '../../_components/back-link';
import styles from '../../_components/settings.module.css';
import admin from '../../admin.module.css';
import { requireSection } from '../../guard';
import { section } from '../../section';
import { SectionError } from '../../ui';
import { roleLabel } from '../../users/role-checkboxes';
import {
  AddCategoryButton,
  AddLimitButton,
  AdvancesSettingsForm,
  BandsForm,
  EditCategoryButton,
  EditLimitButton,
  type BandValue,
} from './expense-setup-forms';

export const metadata: Metadata = { title: 'Expenses · Business OS' };

function receiptText(category: ExpenseCategoryDto): string {
  if (!category.receiptRequired) return 'Not needed';
  return category.receiptExemptBelowNpr
    ? `Below ${nprText(category.receiptExemptBelowNpr)} not needed`
    : 'Always';
}

function bandOf(setting: SettingCurrent): BandValue {
  return {
    value: typeof setting.value === 'string' ? setting.value : '',
    version: setting.version,
  };
}

function CategoryTable({
  categories,
  accounts,
}: {
  categories: readonly ExpenseCategoryDto[];
  accounts: readonly ExpenseAccount[];
}) {
  return (
    <Table caption="Categories" className={admin.local ?? ''}>
      <thead>
        <tr>
          <Th>Name</Th>
          <Th>Expense account</Th>
          <Th>Receipt</Th>
          <Th>Status</Th>
          <Th align="end">
            <span className="sr-only">Actions</span>
          </Th>
        </tr>
      </thead>
      <tbody>
        {categories.map((category) => (
          <tr key={category.id}>
            <Th scope="row">{category.name}</Th>
            <Td>{category.expenseAccountName}</Td>
            <Td>{receiptText(category)}</Td>
            <Td>
              {category.status === 'active' ? (
                <Badge tone="success">Active</Badge>
              ) : (
                <Badge tone="neutral">Retired</Badge>
              )}
            </Td>
            <Td align="end">
              <EditCategoryButton category={category} accounts={accounts} />
            </Td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}

function LimitTable({
  limits,
  categories,
  departments,
}: {
  limits: readonly ExpenseLimitDto[];
  categories: readonly ExpenseCategoryDto[];
  departments: readonly { id: string; name: string }[];
}) {
  const categoryName = new Map(categories.map((c) => [c.id, c.name]));
  const departmentName = new Map(departments.map((d) => [d.id, d.name]));
  return (
    <Table caption="Limits" className={admin.local ?? ''} minWidth={860}>
      <thead>
        <tr>
          <Th>Category</Th>
          <Th>Role</Th>
          <Th>Department</Th>
          <Th>Basis</Th>
          <Th align="end">Limit (NPR)</Th>
          <Th>When over</Th>
          <Th>From</Th>
          <Th>To</Th>
          <Th align="end">
            <span className="sr-only">Actions</span>
          </Th>
        </tr>
      </thead>
      <tbody>
        {limits.map((limit) => (
          <tr key={limit.id}>
            <Td>{limit.categoryId ? (categoryName.get(limit.categoryId) ?? 'Any') : 'Any'}</Td>
            <Td>{limit.roleKey ? roleLabel(limit.roleKey) : 'Any'}</Td>
            <Td>
              {limit.departmentId ? (departmentName.get(limit.departmentId) ?? 'Any') : 'Any'}
            </Td>
            <Td>{EXPENSE_LIMIT_BASIS_LABELS[limit.basis]}</Td>
            <Td align="end">{nprText(limit.limitNpr)}</Td>
            <Td>{EXPENSE_LIMIT_BREACH_LABELS[limit.onBreach]}</Td>
            <Td>{limit.effectiveFrom}</Td>
            <Td>{limit.effectiveTo ?? 'Open'}</Td>
            <Td align="end">
              <EditLimitButton limit={limit} categories={categories} departments={departments} />
            </Td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}

export default async function ExpenseSetupPage() {
  const session = await requireSection('people.expense-setup');
  const [categories, limits, accounts, departments, management, founder, settlementDays, writeOff] =
    await Promise.all([
      section('view expense categories', () => listExpenseCategories(session)),
      section('view expense limits', () => listExpenseLimits(session)),
      section('view expense accounts', () => listExpenseAccounts(session)),
      section('view departments', () => listDepartments(session)),
      section('view the approval bands', () => getSetting(session, 'expense.band.management_npr')),
      section('view the approval bands', () => getSetting(session, 'expense.band.founder_npr')),
      section('view advance settings', () =>
        getSetting(session, 'expense.advance.settlement_days'),
      ),
      section('view advance settings', () =>
        getSetting(session, 'expense.advance.write_off_enabled'),
      ),
    ]);
  const accountList = accounts.ok ? accounts.data : [];
  const categoryList = categories.ok ? categories.data : [];
  const departmentList = departments.ok
    ? departments.data.items.map((d) => ({ id: d.id, name: d.name }))
    : [];

  const savedManagement = management.ok
    ? DecimalString.safeParse(management.data.value).data
    : undefined;
  const savedFounder = founder.ok ? DecimalString.safeParse(founder.data.value).data : undefined;
  const inverted =
    savedManagement !== undefined &&
    savedFounder !== undefined &&
    new Dec(savedFounder).lt(savedManagement);
  const settlementDaysValue = settlementDays.ok
    ? typeof settlementDays.data.value === 'number'
      ? settlementDays.data.value
      : typeof settlementDays.data.value === 'string'
        ? Number(settlementDays.data.value)
        : NaN
    : NaN;
  const savedSettlementDays =
    Number.isInteger(settlementDaysValue) && settlementDaysValue >= 1 && settlementDaysValue <= 365
      ? settlementDaysValue
      : null;
  const savedWriteOff = writeOff.ok && writeOff.data.value === true;

  return (
    <Page className={admin.page}>
      <BackToSettings />
      <PageHeader title="Expenses" description="Categories, limits and approval bands." />
      <div className={styles.column}>
        <Panel
          title="Categories"
          actions={accounts.ok ? <AddCategoryButton accounts={accountList} /> : undefined}
        >
          {!categories.ok ? (
            <SectionError message={categories.message} />
          ) : !accounts.ok ? (
            <SectionError message={accounts.message} />
          ) : categories.data.length > 0 ? (
            <CategoryTable categories={categories.data} accounts={accountList} />
          ) : (
            <EmptyState title="No categories yet" headingLevel={3}>
              Add the first category. Employees cannot file a claim until one exists.
            </EmptyState>
          )}
        </Panel>

        <Panel
          title="Limits"
          actions={
            limits.ok ? (
              <AddLimitButton categories={categoryList} departments={departmentList} />
            ) : undefined
          }
        >
          {!limits.ok ? (
            <SectionError message={limits.message} />
          ) : limits.data.length > 0 ? (
            <LimitTable
              limits={limits.data}
              categories={categoryList}
              departments={departmentList}
            />
          ) : (
            <EmptyState title="No limits yet" headingLevel={3}>
              Without a limit, any amount can be claimed.
            </EmptyState>
          )}
        </Panel>

        <Panel title="Approval bands">
          {inverted ? (
            <Alert tone="warning">
              The saved approval bands are inverted. Claims will require Founder approval once
              approvals are switched on. Correct the thresholds below.
            </Alert>
          ) : null}
          {!management.ok ? (
            <SectionError message={management.message} />
          ) : !founder.ok ? (
            <SectionError message={founder.message} />
          ) : (
            <BandsForm management={bandOf(management.data)} founder={bandOf(founder.data)} />
          )}
          <p className={styles.help}>
            Claims above these amounts need the higher approver once approvals are switched on.
          </p>
        </Panel>

        <Panel title="Advances">
          {!settlementDays.ok ? (
            <SectionError message={settlementDays.message} />
          ) : !writeOff.ok ? (
            <SectionError message={writeOff.message} />
          ) : (
            <AdvancesSettingsForm
              settlementDays={savedSettlementDays}
              settlementVersion={settlementDays.data.version}
              writeOffEnabled={savedWriteOff}
              writeOffVersion={writeOff.data.version}
            />
          )}
        </Panel>
      </div>
    </Page>
  );
}
