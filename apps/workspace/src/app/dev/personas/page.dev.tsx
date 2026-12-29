import { headers } from 'next/headers';
import { notFound } from 'next/navigation';

import { Card } from '@/components/ui/card';
import { CenteredPage } from '@/components/ui/centered-page';
import { localDevelopmentRequest, pickerAccounts } from '@/dev/accounts.server';

import { formatRoleLabel, groupPickerAccounts } from './group-accounts';
import styles from './personas.module.css';

export const dynamic = 'force-dynamic';

export default async function DevPersonasPage() {
  const incoming = await headers();
  if (
    !localDevelopmentRequest(
      new Request(process.env.WORKSPACE_PUBLIC_URL ?? 'http://invalid', { headers: incoming }),
    )
  )
    notFound();
  let accounts;
  try {
    accounts = await pickerAccounts();
  } catch {
    return (
      <CenteredPage>
        <Card role="alert">Development accounts unavailable. Check login-client setup.</Card>
      </CenteredPage>
    );
  }
  const sections = groupPickerAccounts(accounts);
  return (
    <div className={styles.page}>
      <main className={styles.shell} data-marker="BOS_DEV_PERSONA_SWITCHER">
        <header className={styles.header}>
          <h1 className={styles.title}>Development accounts</h1>
          <p className={styles.subtitle}>
            Click a card to sign in with a real development identity ({accounts.length} active).
          </p>
        </header>
        {sections.map((section) => {
          const isFounder = section.id === 'founder';
          const isPortal = section.id === 'portals';
          return (
            <section
              key={section.id}
              className={styles.section}
              aria-labelledby={`personas-${section.id}`}
            >
              <div className={styles.sectionHeader}>
                <h2 id={`personas-${section.id}`} className={styles.sectionTitle}>
                  {section.title}
                </h2>
                <span className={styles.sectionCount}>{section.accounts.length}</span>
              </div>
              <div className={isFounder ? styles.founderGrid : styles.grid}>
                {section.accounts.map((account) => {
                  const roleLabel = formatRoleLabel(account);
                  const cardClass = isFounder
                    ? `${styles.card} ${styles.founderCard}`
                    : styles.card;
                  const roleClass = isFounder
                    ? `${styles.role} ${styles.roleFounder}`
                    : isPortal
                      ? `${styles.role} ${styles.rolePortal}`
                      : styles.role;
                  return (
                    <form
                      noValidate
                      key={account.id}
                      method="post"
                      action={account.action}
                      className={styles.form}
                    >
                      <input type="hidden" name="account" value={account.id} />
                      <button type="submit" aria-label={account.label} className={cardClass}>
                        <span className={styles.topRow}>
                          <span className={styles.name}>{account.label}</span>
                          <span className={roleClass}>{roleLabel}</span>
                        </span>
                        <span className={styles.login}>{account.login}</span>
                      </button>
                    </form>
                  );
                })}
              </div>
            </section>
          );
        })}
      </main>
    </div>
  );
}
