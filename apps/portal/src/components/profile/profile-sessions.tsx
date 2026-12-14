'use client';

import type { RevokeOthersResult, SessionDto, SignInDto } from '@bos/contracts';
import { formatKathmandu } from '@bos/locale';
import { useCallback, useEffect, useRef, useState } from 'react';

import { Alert } from '@/components/portal/alert';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { toast } from '@/components/ui/toast';

import { goToFreshSignIn, meRequest, needsFreshSignIn } from './me-client';
import styles from './profile-dialog.module.css';

/** The person's live sessions and recent sign-ins in the profile dialog. */
export function ProfileSessions() {
  const [sessions, setSessions] = useState<SessionDto[] | null>(null);
  const [sessionsError, setSessionsError] = useState<string | null>(null);
  const [signIns, setSignIns] = useState<SignInDto[] | null>(null);
  const [signInsError, setSignInsError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const mounted = useRef(false);

  const reload = useCallback(
    () =>
      Promise.all([
        meRequest<SessionDto[]>('/api/me/sessions'),
        meRequest<SignInDto[]>('/api/me/sign-ins'),
      ]).then(([sessionResult, signInResult]) => {
        if (!mounted.current) return;
        if (sessionResult.ok) {
          setSessions(sessionResult.data);
          setSessionsError(null);
        } else {
          setSessionsError(sessionResult.message);
        }
        if (signInResult.ok) {
          setSignIns(signInResult.data);
          setSignInsError(null);
        } else {
          setSignInsError(signInResult.message);
        }
        setLoading(false);
      }),
    [],
  );

  useEffect(() => {
    mounted.current = true;
    void reload();
    const onFocus = () => void reload();
    window.addEventListener('focus', onFocus);
    return () => {
      mounted.current = false;
      window.removeEventListener('focus', onFocus);
    };
  }, [reload]);

  const act = useCallback(
    async (
      path: string,
      done: (data: RevokeOthersResult | undefined) => string,
    ): Promise<boolean> => {
      const result = await meRequest<RevokeOthersResult | undefined>(path, { method: 'POST' });
      if (needsFreshSignIn(result)) {
        goToFreshSignIn();
        return false;
      }
      if (result.ok) {
        toast.success(done(result.data));
        await reload();
        return true;
      }
      toast.error(result.message);
      await reload();
      return false;
    },
    [reload],
  );

  return (
    <section aria-labelledby="profile-sessions-title" className={styles.sessions}>
      <h4 id="profile-sessions-title" className={styles.sectionTitle}>
        Sessions
      </h4>
      {loading ? (
        <p className={styles.loading} role="status">
          Loading your sessions
        </p>
      ) : sessionsError !== null ? (
        <Alert
          tone="error"
          role="alert"
          title="Your sessions could not be loaded."
          actions={
            <Button variant="secondary" size="small" onClick={() => void reload()}>
              Try again
            </Button>
          }
        >
          {sessionsError}
        </Alert>
      ) : sessions !== null ? (
        <>
          <ul className={styles.list}>
            {sessions.map((session) => (
              <li className={`${styles.listItem} ${styles.sessionItem}`} key={session.ref}>
                {session.current ? <span className={styles.thisDevice}>This device</span> : null}
                <dl className={styles.sessionFacts}>
                  <dt>Browser</dt>
                  <dd>{session.browser}</dd>
                  <dt>System</dt>
                  <dd>{session.system}</dd>
                  <dt>IP address</dt>
                  <dd>{session.ip ?? 'Not known'}</dd>
                  <dt>Started</dt>
                  <dd>
                    {session.startedAt === null
                      ? 'Not known'
                      : formatKathmandu(new Date(session.startedAt), 'datetime')}
                  </dd>
                  <dt>Last seen</dt>
                  <dd>
                    {session.lastSeenAt === null
                      ? 'Not known'
                      : formatKathmandu(new Date(session.lastSeenAt), 'datetime')}
                  </dd>
                </dl>
                {session.current ? null : (
                  <ConfirmDialog
                    trigger={
                      <Button variant="secondary" size="small">
                        Sign out
                      </Button>
                    }
                    title="Sign out this session?"
                    description={`${session.browser} on ${session.system} will be signed out at its next page.`}
                    confirmLabel="Sign out"
                    onConfirm={() =>
                      act(`/api/me/sessions/${session.ref}/revoke`, () => 'Session signed out.')
                    }
                  />
                )}
              </li>
            ))}
          </ul>
          {sessions.length === 1 && sessions[0]?.current ? (
            <p className={styles.empty}>You are signed in on this device only.</p>
          ) : null}
          {sessions.some((session) => !session.current) ? (
            <ConfirmDialog
              trigger={<Button variant="secondary">Sign out all other sessions</Button>}
              title="Sign out all other sessions?"
              description="Every other browser where you are signed in will be signed out at its next page."
              confirmLabel="Sign out all"
              onConfirm={() =>
                act('/api/me/sessions/revoke-others', (data) => {
                  const count = data?.revoked ?? 0;
                  return count === 1
                    ? '1 other session signed out.'
                    : `${count} other sessions signed out.`;
                })
              }
            />
          ) : null}
        </>
      ) : null}
      <h4 id="profile-sign-ins-title" className={styles.sectionTitle}>
        Recent sign-ins
      </h4>
      {signInsError !== null ? (
        <p className={styles.empty}>Your recent sign-ins could not be loaded.</p>
      ) : signIns === null ? null : signIns.length === 0 ? (
        <p className={styles.empty}>No sign-ins recorded yet.</p>
      ) : (
        <ul className={styles.list} aria-labelledby="profile-sign-ins-title">
          {signIns.map((signIn, index) => (
            <li
              className={`${styles.listItem} ${styles.sessionItem}`}
              key={`${signIn.at}-${index}`}
            >
              <dl className={styles.sessionFacts}>
                <dt>Time</dt>
                <dd>{formatKathmandu(new Date(signIn.at), 'datetime')}</dd>
                <dt>App</dt>
                <dd>{signIn.app === 'workspace' ? 'Workspace' : 'Portal'}</dd>
                <dt>Browser</dt>
                <dd>{`${signIn.browser} on ${signIn.system}`}</dd>
                <dt>IP address</dt>
                <dd>{signIn.ip ?? 'Not known'}</dd>
              </dl>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
