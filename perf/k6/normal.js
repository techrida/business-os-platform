/* global __ENV */
// Normal load: K6_STAFF people (default 25) working at once, each pausing 5-20 s before every action.
// Each person repeatedly picks one task from the mix below. Multi-step tasks reuse the area scripts,
// whose command() calls pause first, so a purchase request moves through approval at human speed.
import exec from 'k6/execution';
import { fail, sleep } from 'k6';
import { request, staffSession } from './lib/staff.js';
import { setThink, summaryTrendStats } from './lib/workload.js';
import { setup as salesSetup, quotation, billing } from './sales.js';
import { approve } from './approvals.js';
import { payment } from './money.js';
import { procurement } from './procurement.js';
import { setup as platformSetup, paths, portal, settings, verification } from './platform.js';

const staff = Number(__ENV.K6_STAFF || 25);
const duration = __ENV.K6_PERF_DURATION || '20m';
const minutes = Number(/^(\d+)m$/.exec(duration)?.[1]);
if (!(staff > 0 && staff <= 50 && minutes > 0))
  throw new Error('Set K6_STAFF and K6_PERF_DURATION in minutes');

export const options = {
  summaryTrendStats,
  scenarios: {
    staff: { executor: 'constant-vus', vus: staff, duration, gracefulStop: '300s', exec: 'work' },
  },
  thresholds: { checks: ['rate>0.99'] },
};

const pause = () => sleep(5 + Math.random() * 15);
setThink(pause);
const get = (token, flow, path) => request(token, flow, 'GET', '/v1/' + path, null, 200);
// Payments settle seeded unpaid invoices. Each person owns 100 of the second half of the list.
const invoiceBase = 5000;

export function setup() {
  // The roles' tokens are fetched once and shared, like the area scripts. Check they outlast the run.
  const longest = staffSession('sales');
  if (longest.expiresAt < Date.now() + (minutes + 10) * 60000)
    fail('Tokens expire before the run ends');
  const procurementRoles = [
    'procurement',
    'warehouse',
    'founder',
    'accountant',
    'finance',
    'management',
  ];
  // Both setups return `customer`: the sales customer ID and the portal customer's token.
  const { customer: portalCustomer, ...platform } = platformSetup();
  return {
    ...platform,
    ...salesSetup(),
    portalCustomer,
    sessions: Object.fromEntries(procurementRoles.map((role) => [role, staffSession(role)])),
  };
}

// Tasks per person, weighted by how often staff do them. Read tasks are one action each.
const reads = {
  page: (d) =>
    get(d.founder, 'sidebar-navigation', paths[Math.floor(Math.random() * paths.length)]),
  inbox: (d) => {
    const who = [d.accountant, d.finance, d.founder][Math.floor(Math.random() * 3)];
    for (const path of [
      'approvals/inbox?limit=25',
      'approvals/inbox/count',
      'approvals/inbox/summary',
    ])
      get(who, 'open-inbox', path);
  },
  audit: (d) => get(d.founder, 'filter-audit-trail', 'audit?entityType=invoices&limit=50'),
  vat: (d) => {
    const today = new Date();
    const from = today.toISOString().slice(0, 7) + '-01';
    const to = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, 0))
      .toISOString()
      .slice(0, 10);
    get(d.finance, 'open-vat-register', 'invoices/vat-register?from=' + from + '&to=' + to);
  },
  receivables: (d) => get(d.finance, 'open-receivables', 'receivables/aging'),
  portalInvoices: (d) =>
    get(d.portalCustomer, 'portal-invoices', 'portal/invoices?limit=25&offset=0'),
  preview: (d) =>
    request(
      d.sales,
      'preview-approval',
      'POST',
      '/v1/approvals/preview',
      {
        documentType: 'test_memo',
        facts: { amountNpr: '1000.00' },
      },
      200,
      'normal-preview-' + exec.vu.idInTest + '-' + Date.now(),
    ),
};
let paid = 0;
const chains = {
  quotation: (d) => quotation(d),
  billing: (d) => billing(d),
  approval: (d) => approve(d),
  payment: (d) => {
    if (paid >= 100) return;
    payment({ ...d, invoiceIndex: invoiceBase + (exec.vu.idInTest - 1) * 100 + paid++ });
  },
  procurement: (d) => procurement(d.sessions),
  verification: (d) => verification(d),
  portal: (d) => portal({ ...d, customer: d.portalCustomer }),
  settings: (d) => settings(d),
};
const weights = {
  page: 250,
  inbox: 120,
  approval: 60,
  quotation: 40,
  billing: 40,
  payment: 40,
  verification: 40,
  audit: 40,
  portalInvoices: 20,
  preview: 40,
  procurement: 30,
  vat: 30,
  receivables: 30,
  portal: 30,
};
// One administrator edits the tenant-wide settings; overlapping editors would only time revision conflicts.
const adminWeights = { ...weights, settings: 120 };
function pick(table) {
  const total = Object.values(table).reduce((a, b) => a + b, 0);
  let r = Math.random() * total;
  for (const [name, weight] of Object.entries(table)) if ((r -= weight) < 0) return name;
  return 'page';
}
let started = false;
export function work(data) {
  if (!started) {
    started = true;
    sleep(Math.random() * 20);
  }
  const task = pick(exec.vu.idInTest === 1 ? adminWeights : weights);
  if (reads[task]) {
    pause();
    reads[task](data);
  } else chains[task](data);
}
