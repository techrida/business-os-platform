import Link from 'next/link';
import {
  Disclosure,
  HelpFooter,
  MarkdownProse,
  RelatedTasks,
  StepCard,
  WorkflowDemo,
} from '@/components/docs';
import { MODULE_LABELS, ROLE_LABELS, type DocRecord } from '@/lib/docs-schema';
import styles from './templates.module.css';

export interface HowToTemplateProps {
  doc: DocRecord;
}

export function HowToTemplate({ doc }: HowToTemplateProps) {
  const { frontmatter } = doc;
  const visibleRoles = frontmatter.roles.slice(0, 3);
  const extraRoles = frontmatter.roles.slice(3);
  const prereqs = frontmatter.prerequisites.filter((item) => item.trim().length > 0);
  const downstreamEffects =
    doc.outcome?.downstreamEffects.filter((effect) => effect.trim().length > 0) ?? [];
  const hasStateChange = Boolean(doc.outcome?.stateChange.trim());
  const hasToast = Boolean(doc.outcome?.toastCopy?.trim());
  const hasRedirect = Boolean(doc.outcome?.redirectPath?.trim());
  const hasOutcome = Boolean(
    doc.outcome && (hasStateChange || hasToast || hasRedirect || downstreamEffects.length > 0),
  );
  const blockedIssues = doc.blockedIssues.filter(
    (issue) => issue.question.trim().length > 0 && issue.answer.trim().length > 0,
  );

  return (
    <article className={styles.article}>
      <header className={styles.docHeader}>
        <nav className={styles.breadcrumb} aria-label="Breadcrumb">
          <Link href="/docs">Docs</Link>
          <span aria-hidden="true">/</span>
          <span>{MODULE_LABELS[frontmatter.module]}</span>
          <span aria-hidden="true">/</span>
          <span aria-current="page">{frontmatter.shortTitle ?? frontmatter.title}</span>
        </nav>

        <h1 className={styles.h1}>{frontmatter.title}</h1>
        <p className={styles.lead}>{frontmatter.description}</p>

        <div className={styles.badgeRow}>
          <span className={`${styles.metaBadge} ${styles.metaBadgePrimary}`}>How-to</span>
          {frontmatter.estimatedMinutes ? (
            <span className={`${styles.metaBadge} ${styles.metaBadgeTime}`}>
              ~{frontmatter.estimatedMinutes} min
            </span>
          ) : null}
          {visibleRoles.map((role, idx) => (
            <span
              key={`${role}-${idx}`}
              className={`${styles.metaBadge} ${styles.metaBadgeNeutral}`}
            >
              {ROLE_LABELS[role] ?? role}
            </span>
          ))}
          {extraRoles.length > 0 ? (
            <span
              className={`${styles.metaBadge} ${styles.metaBadgeNeutral}`}
              title={extraRoles.map((role) => ROLE_LABELS[role] ?? role).join(', ')}
            >
              +{extraRoles.length} more
            </span>
          ) : null}
          <span className={`${styles.metaBadge} ${styles.metaBadgeTime}`}>
            Verified {frontmatter.lastVerified}
          </span>
        </div>
      </header>

      {prereqs.length > 0 ? (
        <section className={styles.prereqCard} aria-labelledby="before-you-start">
          <h2 id="before-you-start" className={styles.prereqTitle}>
            Before you start
          </h2>
          <ul className={styles.prereqList}>
            {prereqs.map((item, idx) => (
              <li key={`${idx}-${item}`}>{item}</li>
            ))}
          </ul>
        </section>
      ) : null}

      {doc.demo ? <WorkflowDemo demo={doc.demo} steps={doc.steps} skipHref="#steps" /> : null}

      {doc.steps.length > 0 ? (
        <section className={styles.section} aria-labelledby="steps">
          <h2 id="steps" className={styles.sectionHeading}>
            Step-by-step instructions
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

      {hasOutcome && doc.outcome ? (
        <section className={styles.section} aria-labelledby="what-changes">
          <h2 id="what-changes" className={styles.sectionHeading}>
            What changes / check it worked
          </h2>
          <div className={styles.outcomeCard}>
            {hasStateChange || hasToast || hasRedirect ? (
              <div className={styles.outcomeFacts}>
                {hasStateChange ? (
                  <div>
                    <div className={styles.outcomeFactLabel}>State change</div>
                    <div className={styles.outcomeFactVal}>{doc.outcome.stateChange}</div>
                  </div>
                ) : null}
                {hasToast ? (
                  <div>
                    <div className={styles.outcomeFactLabel}>Expected toast</div>
                    <div className={styles.outcomeFactVal}>
                      &ldquo;{doc.outcome.toastCopy}&rdquo;
                    </div>
                  </div>
                ) : null}
                {hasRedirect ? (
                  <div>
                    <div className={styles.outcomeFactLabel}>Redirect URL</div>
                    <div className={`${styles.outcomeFactVal} ${styles.outcomeMono}`}>
                      {doc.outcome.redirectPath}
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}

            {downstreamEffects.length > 0 ? (
              <div>
                <div className={styles.outcomeFactLabel} style={{ marginBottom: 4 }}>
                  Downstream effects
                </div>
                <ul className={styles.outcomeEffects}>
                  {downstreamEffects.map((effect, idx) => (
                    <li key={`${idx}-${effect}`}>{effect}</li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        </section>
      ) : null}

      {blockedIssues.length > 0 ? (
        <section className={styles.section} aria-labelledby="common-issues">
          <h2 id="common-issues" className={styles.sectionHeading}>
            Common issues &amp; why a button is disabled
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
            Next steps
          </h2>
          <RelatedTasks links={doc.related} />
        </section>
      ) : null}

      <HelpFooter docSlug={frontmatter.slug} />
    </article>
  );
}
