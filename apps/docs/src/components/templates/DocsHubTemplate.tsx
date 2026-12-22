'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { MODULE_LABELS, type DocApp, type DocModule, type DocType } from '@/lib/docs-schema';
import type { SearchIndexEntry } from '@/lib/docs-store';
import { getCachedSearchIndex, loadSearchIndex } from '@/lib/search-client';
import styles from './templates.module.css';

export interface HubDocSummary {
  slug: string;
  title: string;
  shortTitle?: string | undefined;
  description: string;
  type: DocType;
  app: DocApp;
  module: DocModule;
}

export interface DocsHubTemplateProps {
  docs: HubDocSummary[];
}

const ROLE_CARDS = [
  {
    title: 'Sales & CRM',
    desc: 'Capture leads, move opportunities, send VAT quotations, and track approvals.',
    href: '/docs/roles/sales',
  },
  {
    title: 'Finance & Accounting',
    desc: 'Verify bills, manage TDS & 13% VAT registers, and reconcile receipts.',
    href: '/docs/roles/finance-and-accounting',
  },
  {
    title: 'Procurement, Inventory & Projects',
    desc: 'Issue RFQs, approve purchase orders, confirm goods receipt, and track delivery.',
    href: '/docs/roles/procurement-and-warehouse',
  },
  {
    title: 'Admin & Leadership',
    desc: 'Configure roles, approval thresholds, BS fiscal year calendars, and maker-checker rules.',
    href: '/docs/roles/founder-and-admin',
  },
] as const;

const WORKSPACE_MODULES: DocModule[] = [
  'crm',
  'sales',
  'purchasing',
  'inventory',
  'projects',
  'finance',
  'work',
  'insights',
  'settings',
];

const QUICK_CHIPS = [
  { label: 'Create a lead', href: '/docs/workspace/crm/leads/create-a-lead' },
  { label: 'Approve a PO', href: '/docs/workspace/purchasing/po-approval' },
  { label: 'Quotations overview', href: '/docs/workspace/crm/quotations' },
  { label: 'Sales quickstart', href: '/docs/roles/sales' },
  { label: 'Customer quotes', href: '/docs/portal/customer/quotes-and-approvals' },
  { label: 'Vendor RFQs', href: '/docs/portal/vendor/rfq-and-bids' },
] as const;

export function DocsHubTemplate({ docs }: DocsHubTemplateProps) {
  const [query, setQuery] = useState('');
  const [searchEntries, setSearchEntries] = useState<SearchIndexEntry[]>(
    () => getCachedSearchIndex() ?? [],
  );

  const trimmedQuery = query.trim().toLowerCase();

  useEffect(() => {
    if (!trimmedQuery || searchEntries.length > 0) return;
    let cancelled = false;
    void loadSearchIndex().then((entries) => {
      if (!cancelled && entries.length > 0) setSearchEntries(entries);
    });
    return () => {
      cancelled = true;
    };
  }, [trimmedQuery, searchEntries.length]);

  const matches = useMemo(() => {
    if (!trimmedQuery) return [];
    if (searchEntries.length > 0) {
      return searchEntries
        .filter((e) => e.searchText.includes(trimmedQuery))
        .slice(0, 12)
        .map((e) => ({
          slug: e.slug,
          title: e.title,
          description: e.description,
          module: e.module,
        }));
    }
    return docs
      .filter((doc) => {
        const haystack = [doc.title, doc.description, MODULE_LABELS[doc.module], doc.app]
          .join(' ')
          .toLowerCase();
        return haystack.includes(trimmedQuery);
      })
      .slice(0, 12);
  }, [docs, searchEntries, trimmedQuery]);

  const workspaceDocs = docs.filter((d) => d.app === 'workspace' || d.app === 'shared');
  const portalDocs = docs
    .filter((d) => d.app === 'portal-customer' || d.app === 'portal-vendor' || d.type === 'portal')
    .slice(0, 8);

  const populatedModules = WORKSPACE_MODULES.map((mod) => ({
    module: mod,
    label: MODULE_LABELS[mod],
    items: workspaceDocs.filter((d) => d.module === mod),
  })).filter((group) => group.items.length > 0);

  return (
    <div className={styles.hub}>
      {/* Hero + Instant Search */}
      <section className={styles.hero} aria-label="Search documentation">
        <div>
          <h1 className={styles.heroTitle}>What are you trying to do?</h1>
          <p className={styles.heroSub}>
            Step-by-step guides, workflow overviews, and role quickstarts for Business OS — built
            for teams in Nepal with NPR, BS dates, PAN/VAT, and maker-checker examples.
          </p>
        </div>

        <div className={styles.heroSearchWrap}>
          <svg className={styles.heroSearchIcon} viewBox="0 0 20 20" fill="none" aria-hidden="true">
            <circle cx="9" cy="9" r="6" stroke="currentColor" strokeWidth="1.75" />
            <path
              d="M13.5 13.5L17.5 17.5"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
            />
          </svg>
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search guides, workflows, or terms (e.g. PAN, BS date, VAT, PO approval)…"
            className={styles.heroSearchInput}
            aria-label="Search Business OS documentation"
          />
        </div>

        {trimmedQuery ? (
          <div
            className={styles.searchResultsBox}
            role="region"
            aria-label="Search results"
            aria-live="polite"
          >
            {matches.length > 0 ? (
              matches.map((doc, idx) => (
                <Link
                  key={`${idx}-${doc.slug}`}
                  href={`/docs/${doc.slug}`}
                  className={styles.searchResultLink}
                >
                  <span className={styles.searchResultTitle}>{doc.title}</span>
                  <span className={styles.searchResultMeta}>
                    {MODULE_LABELS[doc.module]}
                    {doc.description.trim() ? ` · ${doc.description}` : ''}
                  </span>
                </Link>
              ))
            ) : (
              <div className={styles.searchResultMeta} style={{ padding: '6px 8px' }}>
                No guides matched &ldquo;{query.trim()}&rdquo;. Try searching for lead, quotation,
                PO, RFQ, or customer.
              </div>
            )}
          </div>
        ) : null}

        <div className={styles.chipRow}>
          <span className={styles.chipLabel}>Popular:</span>
          {QUICK_CHIPS.map((chip) => (
            <Link key={chip.href} href={chip.href} className={styles.taskChip}>
              {chip.label}
            </Link>
          ))}
        </div>
      </section>

      {/* Start by Role */}
      <section aria-labelledby="start-by-role">
        <div className={styles.hubSectionHead}>
          <h2 id="start-by-role" className={styles.hubSectionTitle}>
            Start by role
          </h2>
          <p className={styles.hubSectionSub}>
            Jump into the workflows and handoffs relevant to your team.
          </p>
        </div>
        <div className={styles.roleGrid}>
          {ROLE_CARDS.map((card) => (
            <Link key={card.title} href={card.href} className={styles.roleCard}>
              <div className={styles.roleCardTitle}>{card.title}</div>
              <div className={styles.roleCardDesc}>{card.desc}</div>
            </Link>
          ))}
        </div>
      </section>

      {/* Browse Workspace Modules */}
      {populatedModules.length > 0 ? (
        <section aria-labelledby="workspace-modules">
          <div className={styles.hubSectionHead}>
            <h2 id="workspace-modules" className={styles.hubSectionTitle}>
              Browse Workspace modules
            </h2>
            <p className={styles.hubSectionSub}>
              Staff guides organized to mirror the Business OS sidebar.
            </p>
          </div>
          <div className={styles.moduleGrid}>
            {populatedModules.map((group) => (
              <div key={group.module} className={styles.moduleCard}>
                <h3 className={styles.moduleCardTitle}>{group.label}</h3>
                <ul className={styles.moduleLinks}>
                  {group.items.slice(0, 4).map((doc, idx) => (
                    <li key={`${idx}-${doc.slug}`}>
                      <Link href={`/docs/${doc.slug}`}>{doc.shortTitle ?? doc.title}</Link>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {/* External Customer & Vendor Portal Band */}
      {portalDocs.length > 0 ? (
        <section className={styles.portalBand} aria-labelledby="portal-guides">
          <div className={styles.hubSectionHead} style={{ marginBottom: 0 }}>
            <h2 id="portal-guides" className={styles.hubSectionTitle}>
              Customer &amp; Vendor Portal Guides
            </h2>
            <p className={styles.hubSectionSub}>
              External, plain-language guides written strictly for customers and suppliers — no
              internal Workspace screens or staff jargon.
            </p>
          </div>
          <div className={styles.portalCardGrid}>
            {portalDocs.map((doc, idx) => {
              const lane = doc.app === 'portal-vendor' ? 'Vendor Portal' : 'Customer Portal';
              return (
                <Link
                  key={`${idx}-${doc.slug}`}
                  href={`/docs/${doc.slug}`}
                  className={styles.portalCard}
                >
                  <span className={styles.portalCardBadge}>{lane}</span>
                  <div className={styles.portalCardTitle}>{doc.title}</div>
                  <div className={styles.portalCardDesc}>{doc.description}</div>
                </Link>
              );
            })}
          </div>
        </section>
      ) : null}
    </div>
  );
}
