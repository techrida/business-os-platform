import Link from 'next/link';
import { Disclosure, HelpFooter, MarkdownProse, RelatedTasks, StepCard } from '@/components/docs';
import type { DocRecord } from '@/lib/docs-schema';
import styles from './templates.module.css';

export interface PortalTemplateProps {
  doc: DocRecord;
}

export function PortalTemplate({ doc }: PortalTemplateProps) {
  const { frontmatter } = doc;
  const isVendor = frontmatter.app === 'portal-vendor';
  const portalLabel = isVendor ? 'Vendor Portal' : 'Customer Portal';
  const canDo = doc.portalScope?.canDo.filter((item) => item.trim().length > 0) ?? [];
  const staysInternal =
    doc.portalScope?.staysInternal.filter((item) => item.trim().length > 0) ?? [];
  const hasCanDo = canDo.length > 0;
  const hasStaysInternal = staysInternal.length > 0;
  const scopeHeading =
    hasCanDo && hasStaysInternal
      ? 'What you can do here vs. what stays internal'
      : hasCanDo
        ? 'What you can do here'
        : 'What stays internal';
  const blockedIssues = doc.blockedIssues.filter(
    (issue) => issue.question.trim().length > 0 && issue.answer.trim().length > 0,
  );

  return (
    <article className={styles.article}>
      <header className={styles.docHeader}>
        <nav className={styles.breadcrumb} aria-label="Breadcrumb">
          <Link href="/docs">Docs</Link>
          <span aria-hidden="true">/</span>
          <span>Portal Guides</span>
          <span aria-hidden="true">/</span>
          <span aria-current="page">{portalLabel}</span>
        </nav>

        <h1 className={styles.h1}>{frontmatter.title}</h1>
        <p className={styles.lead}>{frontmatter.description}</p>

        <div className={styles.badgeRow}>
          <span className={`${styles.metaBadge} ${styles.metaBadgePortal}`}>{portalLabel}</span>
          <span className={`${styles.metaBadge} ${styles.metaBadgeNeutral}`}>External Guide</span>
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

      {hasCanDo || hasStaysInternal ? (
        <section className={styles.section} aria-labelledby="portal-scope">
          <h2 id="portal-scope" className={styles.sectionHeading}>
            {scopeHeading}
          </h2>
          <div
            className={`${styles.portalScopeGrid} ${!(hasCanDo && hasStaysInternal) ? styles.portalScopeGridSingle : ''}`}
          >
            {hasCanDo ? (
              <div className={styles.portalCanDo}>
                <h3 className={styles.portalScopeTitle}>What you can do here</h3>
                <ul className={styles.portalScopeList}>
                  {canDo.map((item, idx) => (
                    <li key={`${idx}-${item}`}>{item}</li>
                  ))}
                </ul>
              </div>
            ) : null}
            {hasStaysInternal ? (
              <div className={styles.portalInternal}>
                <h3 className={styles.portalScopeTitle}>What stays internal</h3>
                <ul className={styles.portalScopeList}>
                  {staysInternal.map((item, idx) => (
                    <li key={`${idx}-${item}`}>{item}</li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        </section>
      ) : null}

      {doc.steps.length > 0 ? (
        <section className={styles.section} aria-labelledby="steps">
          <h2 id="steps" className={styles.sectionHeading}>
            How it works
          </h2>
          <ol className={styles.stepsList}>
            {doc.steps.map((step, index) => (
              <StepCard key={`${step.id}-${index}`} step={step} index={index} />
            ))}
          </ol>
        </section>
      ) : null}

      {doc.bodyMarkdown.trim() ? (
        <section className={styles.section}>
          <MarkdownProse markdown={doc.bodyMarkdown} />
        </section>
      ) : null}

      {blockedIssues.length > 0 ? (
        <section className={styles.section} aria-labelledby="common-issues">
          <h2 id="common-issues" className={styles.sectionHeading}>
            Common questions
          </h2>
          <div>
            {blockedIssues.map((issue, idx) => (
              <Disclosure
                key={`${idx}-${issue.question}`}
                question={issue.question}
                answer={issue.answer}
              />
            ))}
          </div>
        </section>
      ) : null}

      {doc.related.length > 0 ? (
        <section className={styles.section} aria-labelledby="related-guides">
          <h2 id="related-guides" className={styles.sectionHeading}>
            More portal guides
          </h2>
          <RelatedTasks links={doc.related} />
        </section>
      ) : null}

      <HelpFooter docSlug={frontmatter.slug} />
    </article>
  );
}
