'use client';

import styles from './profile-dialog.module.css';

/** The person's sign-in methods. */
export function ProfileSecurity() {
  return (
    <section className={styles.security} aria-labelledby="profile-security-title">
      <h3 id="profile-security-title" className={styles.sectionTitle}>
        Sign-in and security
      </h3>
    </section>
  );
}
