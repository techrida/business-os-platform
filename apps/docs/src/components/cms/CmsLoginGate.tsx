'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';

import styles from './cms.module.css';
import { AlertIcon, EyeIcon, EyeOffIcon, LockIcon } from './icons';

export function CmsLoginGate() {
  const router = useRouter();
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!password.trim()) {
      setError('Enter the Docs CMS password.');
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const response = await fetch('/api/docs-cms/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      const data = (await response.json().catch(() => null)) as { error?: string } | null;
      if (!response.ok) {
        setError(data?.error ?? 'Incorrect password.');
        setSubmitting(false);
        return;
      }

      setPassword('');
      router.refresh();
    } catch {
      setError('Could not reach the Docs CMS authentication endpoint. Try again.');
      setSubmitting(false);
    }
  }

  return (
    <div className={styles.cmsRoot}>
      <main className={styles.gatePage}>
        <section className={styles.gateCard} aria-labelledby="cms-gate-title">
          <div className={styles.gateBrand}>
            <LockIcon size={14} />
            <span>Business OS Docs CMS</span>
          </div>

          <h1 id="cms-gate-title" className={styles.gateTitle}>
            Unlock documentation editor
          </h1>
          <p className={styles.gateDescription}>
            Enter the CMS password to edit guides, manage screenshots and video clips, and draw
            interactive annotations.
          </p>

          <form
            className={styles.gateForm}
            onSubmit={(event) => void handleSubmit(event)}
            noValidate
          >
            {error && (
              <div
                id="docs-cms-password-error"
                className={styles.alertError}
                role="alert"
                aria-live="assertive"
              >
                <AlertIcon size={16} style={{ flexShrink: 0, marginTop: 1 }} />
                <span>{error}</span>
              </div>
            )}

            <div className={styles.field}>
              <label htmlFor="docs-cms-password" className={styles.label}>
                Password
              </label>
              <div className={styles.passwordWrap}>
                <input
                  id="docs-cms-password"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  autoFocus
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className={`${styles.input} ${styles.passwordInput}`}
                  placeholder="Enter CMS password"
                  disabled={submitting}
                  aria-invalid={error ? 'true' : undefined}
                  aria-describedby={error ? 'docs-cms-password-error' : undefined}
                />
                <button
                  type="button"
                  className={styles.passwordToggle}
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  title={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOffIcon size={16} /> : <EyeIcon size={16} />}
                </button>
              </div>
            </div>

            <button type="submit" className={styles.btnPrimary} disabled={submitting}>
              {submitting ? 'Verifying…' : 'Unlock Docs CMS'}
            </button>
          </form>

          <div className={styles.gateFooter}>
            <Link href="/docs" className={styles.linkBack}>
              ← Back to /docs
            </Link>
            <span className={styles.labelHint}>24-hour session cookie</span>
          </div>
        </section>
      </main>
    </div>
  );
}
