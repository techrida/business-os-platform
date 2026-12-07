'use client';

import { useEffect, useState } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Panel, Skeleton } from '@/components/ui/panel';

import { loadCommentsAction } from './actions';
import { CommentForm } from './comment-form';
import { CommentItem } from './comment-item';
import type { CommentsLoad } from './model';
import styles from './record-comments.module.css';

export interface RecordCommentsProps {
  subjectType: string;
  subjectId: string;
}

/**
 * The comments of one record: reads the thread, adds, edits and removes. It loads through a Server
 * Action after it mounts (not an async Server Component), so the record pages can still be
 * rendered to static markup in their tests.
 */
export function RecordComments({ subjectType, subjectId }: RecordCommentsProps) {
  const [load, setLoad] = useState<CommentsLoad | null>(null);
  const [reloadCount, setReloadCount] = useState(0);

  useEffect(() => {
    let live = true;
    void loadCommentsAction(subjectType, subjectId)
      .then((r) => {
        if (live) setLoad(r);
      })
      .catch(() => {
        if (live) setLoad({ ok: false, status: 0, message: 'Comments could not be loaded.' });
      });
    return () => {
      live = false;
    };
  }, [subjectType, subjectId, reloadCount]);

  const reload = () => setReloadCount((n) => n + 1);

  return (
    <Panel title="Comments" className={styles.panel}>
      {load === null ? (
        <div aria-busy="true">
          <Skeleton />
          <Skeleton />
          <Skeleton />
        </div>
      ) : !load.ok ? (
        <Alert
          tone={load.status === 403 ? 'info' : 'error'}
          role="alert"
          title="Comments could not be loaded"
          actions={
            <Button variant="secondary" size="small" onClick={reload}>
              Try again
            </Button>
          }
        >
          {load.message}
        </Alert>
      ) : (
        <>
          {load.truncated ? <p className={styles.note}>Showing the first 500 comments.</p> : null}
          {load.comments.length === 0 ? (
            <EmptyState title="No comments yet." icon="inbox" headingLevel={3} />
          ) : (
            <ol className={styles.thread}>
              {load.comments.map((c) => (
                <li key={c.id}>
                  <CommentItem
                    comment={c}
                    people={load.people}
                    bodyMax={load.bodyMax}
                    onChanged={reload}
                  />
                </li>
              ))}
            </ol>
          )}
          <CommentForm
            mode="add"
            subjectType={subjectType}
            subjectId={subjectId}
            people={load.people}
            bodyMax={load.bodyMax}
            attachmentsMax={load.attachmentsMax}
            onDone={reload}
          />
        </>
      )}
    </Panel>
  );
}
