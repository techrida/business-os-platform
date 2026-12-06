import 'server-only';

// Platform's portal to-do sources. Only Platform units edit this file.
import type { PortalInvoiceListItem, PortalProjectSummary } from '@bos/contracts';
import { formatKathmandu } from '@bos/locale';

import { isPastValidUntil, todayInKathmandu } from '@/components/portal/quotation-status';
import { BILL_STATUS_LOOK } from '@/components/vendor/vendor-status';
import { listPortalQuotations } from '@/lib/api';
import { listPortalChangeRequests, listPortalUatSessions } from '@/lib/api-projects';
import { listPortalInvoicesPage } from '@/lib/api.billing';
import { listVendorBills, listVendorRfqs } from '@/lib/api.vendor';
import { displayFormat } from '@/lib/display';
import { getPortalDisplay } from '@/lib/portal-display';
import type { Session } from '@/lib/session';

import { addDays, daysBetween } from './dates';
import { homeProjects } from './projects';
import type { PortalTodoItem, PortalTodoSource } from './types';

/** True for a decimal string above zero; the string is never turned into a float. */
function isPositive(amount: string): boolean {
  return !amount.trim().startsWith('-') && /[1-9]/.test(amount);
}

export function invoiceTitle(i: PortalInvoiceListItem, today: string): string {
  const name = i.kind === 'debit_note' ? 'Debit note' : 'Invoice';
  if (i.dueDate === null) return `${name} ${i.number} is open`;
  const n = daysBetween(today, i.dueDate);
  if (n > 1) return `${name} ${i.number} due in ${n} days`;
  if (n === 1) return `${name} ${i.number} due tomorrow`;
  if (n === 0) return `${name} ${i.number} due today`;
  if (n === -1) return `${name} ${i.number} overdue by 1 day`;
  return `${name} ${i.number} overdue by ${-n} days`;
}

export function rfqTitle(number: string, n: number): string {
  if (n <= 0) return `RFQ ${number} closes today`;
  if (n === 1) return `RFQ ${number} closes tomorrow`;
  return `RFQ ${number} closes in ${n} days`;
}

/** Runs `read` for each open project (failures dropped) and maps its rows to items. */
async function perProject<T>(
  session: Session,
  read: (session: Session, projectId: string) => Promise<T[]>,
  toItems: (rows: T[], project: PortalProjectSummary) => PortalTodoItem[],
): Promise<PortalTodoItem[]> {
  const projects = await homeProjects(session);
  const settled = await Promise.allSettled(projects.map((p) => read(session, p.id)));
  return settled.flatMap((result, k) => {
    const project = projects[k];
    return result.status === 'fulfilled' && project ? toItems(result.value, project) : [];
  });
}

const quotationsToAnswer: PortalTodoSource = {
  id: 'core.quotations-to-answer',
  audience: 'customer',
  async load(session) {
    try {
      const today = todayInKathmandu();
      const { money } = displayFormat(await getPortalDisplay(session));
      const quotations = await listPortalQuotations(session);
      return quotations
        .filter((q) => q.status === 'sent' && !isPastValidUntil(q.validUntil, today))
        .map((q) => ({
          id: q.id,
          title: `Quotation ${q.number} is waiting for your answer`,
          detail: money(q.total, q.currency),
          href: `/quotations/${q.id}`,
          action: 'Review',
          dueOn: q.validUntil,
        }));
    } catch {
      return [];
    }
  },
};

const invoicesDue: PortalTodoSource = {
  id: 'core.invoices-due',
  audience: 'customer',
  async load(session) {
    try {
      const today = todayInKathmandu();
      const { money } = displayFormat(await getPortalDisplay(session));
      const page = await listPortalInvoicesPage(session, {
        kind: ['tax_invoice', 'debit_note'],
        limit: 100,
        offset: 0,
      });
      return page.items
        .filter((i) => isPositive(i.openAmount))
        .map((i) => ({
          id: i.id,
          title: invoiceTitle(i, today),
          detail: money(i.openAmount, i.currency),
          href: `/payments/new?invoice=${i.id}`,
          action: 'Send payment proof',
          dueOn: i.dueDate,
        }));
    } catch {
      return [];
    }
  },
};

const changeRequestsToApprove: PortalTodoSource = {
  id: 'core.change-requests-to-approve',
  audience: 'customer',
  adminOnly: true,
  async load(session) {
    try {
      const { money } = displayFormat(await getPortalDisplay(session));
      return await perProject(session, listPortalChangeRequests, (rows, p) =>
        rows
          .filter((cr) => cr.status === 'awaiting_your_approval')
          .map((cr) => ({
            id: cr.id,
            title: `Change request ${cr.number} needs your approval`,
            detail:
              cr.amount !== null && cr.currency !== null
                ? `${p.name} · ${money(cr.amount, cr.currency)}`
                : p.name,
            href: `/projects/${p.id}`,
            action: 'Review',
            dueOn: null,
          })),
      );
    } catch {
      return [];
    }
  },
};

const uatToSign: PortalTodoSource = {
  id: 'core.uat-to-sign',
  audience: 'customer',
  adminOnly: true,
  async load(session) {
    try {
      return await perProject(session, listPortalUatSessions, (rows, p) =>
        rows
          .filter((s) => s.status === 'sent_to_customer')
          .map((s) => ({
            id: s.id,
            title: `UAT "${s.title}" is ready for your sign-off`,
            detail: p.name,
            href: `/projects/${p.id}`,
            action: 'Review',
            dueOn: null,
          })),
      );
    } catch {
      return [];
    }
  },
};

const rfqsOpen: PortalTodoSource = {
  id: 'core.rfqs-open',
  audience: 'vendor',
  async load(session) {
    try {
      const today = todayInKathmandu();
      const rfqs = await listVendorRfqs(session);
      return rfqs
        .filter((r) => new Date(r.deadline).getTime() >= Date.now())
        .map((r) => {
          const deadline = new Date(r.deadline);
          const closesOn = todayInKathmandu(deadline);
          return {
            id: r.id,
            title: rfqTitle(r.number, daysBetween(today, closesOn)),
            detail: `Closes ${formatKathmandu(deadline, 'datetime')}`,
            href: `/vendor/rfqs/${r.id}`,
            action: 'Submit quotation',
            dueOn: closesOn,
          };
        });
    } catch {
      return [];
    }
  },
};

const billsStatus: PortalTodoSource = {
  id: 'core.bills-status',
  audience: 'vendor',
  async load(session) {
    try {
      const today = todayInKathmandu();
      const { money, day } = displayFormat(await getPortalDisplay(session));
      const recent = addDays(today, -30);
      const bills = await listVendorBills(session);
      return bills.flatMap((b): PortalTodoItem[] => {
        if (b.status === 'rejected') return [];
        const href = `/vendor/bills/${b.id}`;
        const last = b.payments.reduce<(typeof b.payments)[number] | undefined>(
          (latest, p) => (latest === undefined || p.paidOn > latest.paidOn ? p : latest),
          undefined,
        );
        if (last === undefined) {
          return [
            {
              id: b.id,
              title: `Bill ${b.number} · ${BILL_STATUS_LOOK[b.status].label}`,
              detail: money(b.payableTotal, b.currency),
              href,
              action: 'Open',
              dueOn: null,
            },
          ];
        }
        if (last.paidOn < recent) return [];
        return [
          {
            id: b.id,
            title: `Bill ${b.number} paid on ${day(last.paidOn)}`,
            detail: `${money(last.amount, b.currency)} · reference ${last.reference}`,
            href,
            action: 'Open',
            dueOn: null,
          },
        ];
      });
    } catch {
      return [];
    }
  },
};

export const CORE_PORTAL_TODOS: readonly PortalTodoSource[] = [
  quotationsToAnswer,
  invoicesDue,
  changeRequestsToApprove,
  uatToSign,
  rfqsOpen,
  billsStatus,
];
