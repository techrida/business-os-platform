import Link from 'next/link';
import { Checklist, HelpFooter, MarkdownProse, RelatedTasks, RoleGate } from '@/components/docs';
import { ROLE_LABELS, type DocRecord } from '@/lib/docs-schema';
import styles from './templates.module.css';

export interface QuickstartTemplateProps {
  doc: DocRecord;
}

export function QuickstartTemplate({ doc }: QuickstartTemplateProps) {
  const { frontmatter } = doc;
  const glanceWhere = doc.atAGlance?.where.trim() ?? '';
  const glanceWho = doc.atAGlance?.who.trim() ?? '';
  const glanceConnectsTo = doc.atAGlance?.connectsTo.trim() ?? '';
  const hasGlance = Boolean(glanceWhere || glanceWho || glanceConnectsTo);
  const handoffFrom = doc.handoffs?.from.filter((item) => item.trim().length > 0) ?? [];
  const handoffTo = doc.handoffs?.to.filter((item) => item.trim().length > 0) ?? [];
  const hasFrom = handoffFrom.length > 0;
  const hasTo = handoffTo.length > 0;
  const trimmedMakerChecker = doc.makerCheckerNote?.trim();
  const hasPermissions = doc.roleMatrix.length > 0 || Boolean(trimmedMakerChecker);
  const keyRules = doc.keyRules.filter((rule) => rule.title.trim() || rule.body.trim());

  return (
    <article className={styles.article}>
      <header className={styles.docHeader}>
        <nav className={styles.breadcrumb} aria-label="Breadcrumb">
          <Link href="/docs">Docs</Link>
          <span aria-hidden="true">/</span>
          <span>Role Quickstarts</span>
          <span aria-hidden="true">/</span>
          <span aria-current="page">{frontmatter.shortTitle ?? frontmatter.title}</span>
        </nav>

        <h1 className={styles.h1}>{frontmatter.title}</h1>
        <p className={styles.lead}>{frontmatter.description}</p>

        <div className={styles.badgeRow}>
          <span className={`${styles.metaBadge} ${styles.metaBadgePrimary}`}>Quickstart</span>
          {frontmatter.roles.map((role, idx) => (
            <span
              key={`${role}-${idx}`}
              className={`${styles.metaBadge} ${styles.metaBadgeNeutral}`}
            >
              {ROLE_LABELS[role] ?? role}
            </span>
          ))}
          {frontmatter.estimatedMinutes ? (
            <span className={`${styles.metaBadge} ${styles.metaBadgeTime}`}>
              ~{frontmatter.estimatedMinutes} min
            </span>
          ) : null}
          <span className={`${styles.metaBadge} ${styles.metaBadgeTime}`}>
            Verified {frontmatter.lastVerified}
          </span>
        </div>
      </header>

      {hasGlance ? (
        <section className={styles.section} aria-labelledby="at-a-glance">
          <h2 id="at-a-glance" className={styles.sectionHeading}>
            Role scope &amp; sidebar access
          </h2>
          <div className={styles.glanceGrid}>
            {glanceWhere ? (
              <div className={styles.glanceCard}>
                <span className={styles.glanceLabel}>Visible sidebar groups</span>
                <span className={styles.glanceValue}>{glanceWhere}</span>
              </div>
            ) : null}
            {glanceWho ? (
              <div className={styles.glanceCard}>
                <span className={styles.glanceLabel}>Primary responsibility</span>
                <span className={styles.glanceValue}>{glanceWho}</span>
              </div>
            ) : null}
            {glanceConnectsTo ? (
              <div className={styles.glanceCard}>
                <span className={styles.glanceLabel}>Key collaborators</span>
                <span className={styles.glanceValue}>{glanceConnectsTo}</span>
              </div>
            ) : null}
          </div>
        </section>
      ) : null}

      {doc.checklist.length > 0 ? (
        <section className={styles.section} aria-labelledby="first-day-checklist">
          <h2 id="first-day-checklist" className={styles.sectionHeading}>
            First-day checklist
          </h2>
          <Checklist storageKey={frontmatter.slug} items={doc.checklist} />
        </section>
      ) : null}

      {hasFrom || hasTo ? (
        <section className={styles.section} aria-labelledby="handoffs">
          <h2 id="handoffs" className={styles.sectionHeading}>
            Team handoffs
          </h2>
          <div
            className={`${styles.handoffGrid} ${!(hasFrom && hasTo) ? styles.handoffGridSingle : ''}`}
          >
            {hasFrom ? (
              <div className={styles.handoffCard}>
                <div className={styles.handoffLabel}>Handed to you (From)</div>
                <ul className={styles.handoffList}>
                  {handoffFrom.map((item, idx) => (
                    <li key={`${idx}-${item}`}>{item}</li>
                  ))}
                </ul>
              </div>
            ) : null}
            {hasFrom && hasTo ? (
              <div className={styles.handoffDivider} aria-hidden="true">
                → You →
              </div>
            ) : null}
            {hasTo ? (
              <div className={styles.handoffCard}>
                <div className={styles.handoffLabel}>You hand off (To)</div>
                <ul className={styles.handoffList}>
                  {handoffTo.map((item, idx) => (
                    <li key={`${idx}-${item}`}>{item}</li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        </section>
      ) : null}

      {hasPermissions ? (
        <section className={styles.section} aria-labelledby="role-permissions">
          <h2 id="role-permissions" className={styles.sectionHeading}>
            Access summary
          </h2>
          <RoleGate matrix={doc.roleMatrix} makerCheckerNote={trimmedMakerChecker} />
        </section>
      ) : null}

      {keyRules.length > 0 ? (
        <section className={styles.section} aria-labelledby="key-rules">
          <h2 id="key-rules" className={styles.sectionHeading}>
            Top rules to remember
          </h2>
          <div className={styles.rulesGrid}>
            {keyRules.map((rule, idx) => (
              <div key={`${idx}-${rule.title}`} className={styles.ruleCard}>
                <h3 className={styles.ruleTitle}>{rule.title}</h3>
                <p className={styles.ruleBody}>{rule.body}</p>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {doc.bodyMarkdown.trim() ? (
        <section className={styles.section}>
          <MarkdownProse markdown={doc.bodyMarkdown} />
        </section>
      ) : null}

      {doc.related.length > 0 ? (
        <section className={styles.section} aria-labelledby="related-guides">
          <h2 id="related-guides" className={styles.sectionHeading}>
            Recommended guides
          </h2>
          <RelatedTasks links={doc.related} />
        </section>
      ) : null}

      <HelpFooter docSlug={frontmatter.slug} />
    </article>
  );
}
