import Link from 'next/link';
import {
  AnnotatedShot,
  HelpFooter,
  MarkdownProse,
  RelatedTasks,
  RoleGate,
  StateFlow,
} from '@/components/docs';
import { MODULE_LABELS, type DocRecord } from '@/lib/docs-schema';
import styles from './templates.module.css';

export interface OverviewTemplateProps {
  doc: DocRecord;
}

export function OverviewTemplate({ doc }: OverviewTemplateProps) {
  const { frontmatter } = doc;
  const glanceWhere = doc.atAGlance?.where.trim() ?? '';
  const glanceWho = doc.atAGlance?.who.trim() ?? '';
  const glanceConnectsTo = doc.atAGlance?.connectsTo.trim() ?? '';
  const hasGlance = Boolean(glanceWhere || glanceWho || glanceConnectsTo);
  const hasStateFlow = doc.stateFlow.some((n) => n.branch === 'main' || n.branch === 'exception');
  const trimmedMakerChecker = doc.makerCheckerNote?.trim();
  const hasPermissions = doc.roleMatrix.length > 0 || Boolean(trimmedMakerChecker);
  const keyRules = doc.keyRules.filter((rule) => rule.title.trim() || rule.body.trim());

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
          <span className={`${styles.metaBadge} ${styles.metaBadgePrimary}`}>Overview</span>
          <span className={`${styles.metaBadge} ${styles.metaBadgeNeutral}`}>
            {frontmatter.app === 'workspace' ? 'Workspace' : 'Shared'}
          </span>
          <span className={`${styles.metaBadge} ${styles.metaBadgeTime}`}>
            Verified {frontmatter.lastVerified}
          </span>
        </div>
      </header>

      {hasGlance ? (
        <section className={styles.section} aria-labelledby="at-a-glance">
          <h2 id="at-a-glance" className={styles.sectionHeading}>
            At a glance
          </h2>
          <div className={styles.glanceGrid}>
            {glanceWhere ? (
              <div className={styles.glanceCard}>
                <span className={styles.glanceLabel}>Where in sidebar</span>
                <span className={styles.glanceValue}>{glanceWhere}</span>
              </div>
            ) : null}
            {glanceWho ? (
              <div className={styles.glanceCard}>
                <span className={styles.glanceLabel}>Who uses it</span>
                <span className={styles.glanceValue}>{glanceWho}</span>
              </div>
            ) : null}
            {glanceConnectsTo ? (
              <div className={styles.glanceCard}>
                <span className={styles.glanceLabel}>Connects to</span>
                <span className={styles.glanceValue}>{glanceConnectsTo}</span>
              </div>
            ) : null}
          </div>
        </section>
      ) : null}

      {doc.anatomyShot ? (
        <section className={styles.section} aria-labelledby="screen-anatomy">
          <h2 id="screen-anatomy" className={styles.sectionHeading}>
            Screen anatomy
          </h2>
          <AnnotatedShot shot={doc.anatomyShot} />
        </section>
      ) : null}

      {hasStateFlow ? (
        <section className={styles.section} aria-labelledby="lifecycle-statuses">
          <h2 id="lifecycle-statuses" className={styles.sectionHeading}>
            Lifecycle &amp; statuses
          </h2>
          <StateFlow nodes={doc.stateFlow} />
        </section>
      ) : null}

      {hasPermissions ? (
        <section className={styles.section} aria-labelledby="permissions-rules">
          <h2 id="permissions-rules" className={styles.sectionHeading}>
            Permissions &amp; maker-checker rules
          </h2>
          <RoleGate
            roles={frontmatter.roles}
            matrix={doc.roleMatrix}
            makerCheckerNote={trimmedMakerChecker}
          />
        </section>
      ) : null}

      {keyRules.length > 0 ? (
        <section className={styles.section} aria-labelledby="key-rules">
          <h2 id="key-rules" className={styles.sectionHeading}>
            Key rules &amp; gotchas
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
            Step-by-step guides
          </h2>
          <RelatedTasks links={doc.related} />
        </section>
      ) : null}

      <HelpFooter docSlug={frontmatter.slug} />
    </article>
  );
}
