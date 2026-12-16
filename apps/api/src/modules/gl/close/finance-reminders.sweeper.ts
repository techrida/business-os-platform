import {
  bankReconciliations,
  companyBankAccounts,
  fiscalPeriods,
  glBooks,
  organizations,
  postingExceptions,
  scoped,
} from '@bos/db';
import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { type Job, Queue } from 'bullmq';
import { and, desc, eq, sql } from 'drizzle-orm';

import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import { READ_ONLY, type TxScope } from '../../../platform/db/tx';
import { TenantRunner } from '../../../platform/db/tenant-run';
import { NotifyService } from '../../../platform/notify/notify.service';
import { SettingsService } from '../../../platform/settings/settings.service';
import { kathmanduDay } from '../../invoices/invoice-support';
import {
  FINANCE_REMINDERS_CRON,
  FINANCE_REMINDERS_DAILY_JOB,
  FINANCE_REMINDERS_QUEUE,
  FINANCE_REMINDERS_TZ,
} from './finance-reminders.constants';

export interface FinanceRemindersResult {
  tenants: number;
  organizations: number;
  sent: number;
  failed: { tenantId: string; message: string }[];
}

@Injectable()
export class FinanceRemindersSweeper {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly tenants: TenantRunner,
    private readonly notify: NotifyService,
    private readonly settings: SettingsService,
  ) {}

  async run(now: Date = new Date()): Promise<FinanceRemindersResult> {
    const day = kathmanduDay(now);
    let organizationsCount = 0;
    let sent = 0;
    const sweep = await this.tenants.forEachTenant('finance-reminders', async (scope, actor) => {
      const orgs = await this.tenants.runInTenant(
        scope,
        actor,
        (tx) =>
          tx
            .select({ id: organizations.id })
            .from(organizations)
            .where(eq(organizations.tenantId, scope.tenantId)),
        READ_ONLY,
      );
      for (const org of orgs) {
        organizationsCount += 1;
        const orgScope = { tenantId: scope.tenantId, organizationId: org.id };
        const targetDays = await this.settings.get(orgScope, 'gl.period_close_target_days');
        const count = await this.tenants.runInTenant(orgScope, actor, (tx) =>
          this.remindOne(tx, orgScope, day, targetDays),
        );
        sent += count;
      }
    });
    return {
      tenants: sweep.tenants,
      organizations: organizationsCount,
      sent,
      failed: [...sweep.failed],
    };
  }

  private async remindOne(
    tx: DbTransaction,
    scope: TxScope,
    day: string,
    targetDays: number,
  ): Promise<number> {
    const [books] = await tx
      .select({
        state: glBooks.state,
        currentGeneration: glBooks.currentGeneration,
      })
      .from(glBooks)
      .where(scoped(scope).where(glBooks));
    if (books === undefined || books.state === 'setup') return 0;

    let sent = 0;
    const exceptions = await tx.execute<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM app.posting_exceptions
      WHERE tenant_id = ${scope.tenantId} AND organization_id = ${scope.organizationId}
        AND status = 'open' AND generation = ${books.currentGeneration}`);
    const n = exceptions.rows[0]?.n ?? 0;
    if (n > 0) {
      await this.notify.notifyRole(tx, 'finance', {
        title: 'Posting exceptions are open',
        body: `${n} documents are not in the books yet`,
        link: '/accounting/exceptions',
        dedupeKey: `finance.reminder:exceptions:${day}`,
      });
      sent += 1;
    }

    if (targetDays > 0) {
      const periods = await tx
        .select({
          id: fiscalPeriods.id,
          name: fiscalPeriods.name,
          endDate: fiscalPeriods.endDate,
        })
        .from(fiscalPeriods)
        .where(
          scoped(scope).where(
            fiscalPeriods,
            and(
              sql`${fiscalPeriods.status} <> 'hard_closed'`,
              sql`${fiscalPeriods.endDate} < ${day}`,
            ),
          ),
        );
      for (const period of periods) {
        const age = Math.round((Date.parse(day) - Date.parse(period.endDate)) / 86_400_000);
        if (age > targetDays) {
          await this.notify.notifyRole(tx, 'finance', {
            title: `${period.name} is not closed`,
            body: `It ended ${age} days ago`,
            link: '/accounting/periods',
            dedupeKey: `finance.reminder:period:${period.id}:${day}`,
          });
          sent += 1;
        }
      }
    }

    const [last] = await tx
      .select({ endDate: fiscalPeriods.endDate })
      .from(fiscalPeriods)
      .where(scoped(scope).where(fiscalPeriods, sql`${fiscalPeriods.endDate} < ${day}`))
      .orderBy(desc(fiscalPeriods.endDate))
      .limit(1);
    if (last !== undefined) {
      const accounts = await tx
        .select({ id: companyBankAccounts.id, name: companyBankAccounts.name })
        .from(companyBankAccounts)
        .where(scoped(scope).where(companyBankAccounts, eq(companyBankAccounts.status, 'active')));
      for (const account of accounts) {
        const [reconciledRow] = await tx
          .select({ asOfDate: bankReconciliations.asOfDate })
          .from(bankReconciliations)
          .where(
            scoped(scope).where(
              bankReconciliations,
              and(
                eq(bankReconciliations.bankAccountId, account.id),
                eq(bankReconciliations.status, 'approved'),
              ),
            ),
          )
          .orderBy(desc(bankReconciliations.asOfDate))
          .limit(1);
        const reconciled = reconciledRow?.asOfDate;
        if (reconciled === undefined || reconciled < last.endDate) {
          await this.notify.notifyRole(tx, 'finance', {
            title: 'A bank account is not reconciled',
            body: `${account.name}: last reconciled ${reconciled ?? 'Never'}`,
            link: `/accounting/bank/${account.id}`,
            dedupeKey: `finance.reminder:reconciliation:${account.id}:${day}`,
          });
          sent += 1;
        }
      }
    }
    return sent;
  }
}

@Processor(FINANCE_REMINDERS_QUEUE)
export class FinanceRemindersProcessor extends WorkerHost {
  constructor(private readonly sweeper: FinanceRemindersSweeper) {
    super();
  }

  async process(job: Job): Promise<FinanceRemindersResult> {
    if (job.name === FINANCE_REMINDERS_DAILY_JOB) {
      return this.sweeper.run();
    }
    throw new Error(`Unknown finance reminders job: ${job.name}`);
  }
}

@Injectable()
export class FinanceRemindersScheduler implements OnApplicationBootstrap {
  constructor(@InjectQueue(FINANCE_REMINDERS_QUEUE) private readonly queue: Queue) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.queue.upsertJobScheduler(
      FINANCE_REMINDERS_DAILY_JOB,
      { pattern: FINANCE_REMINDERS_CRON, tz: FINANCE_REMINDERS_TZ },
      { name: FINANCE_REMINDERS_DAILY_JOB, opts: { removeOnComplete: 5, removeOnFail: 20 } },
    );
  }
}
