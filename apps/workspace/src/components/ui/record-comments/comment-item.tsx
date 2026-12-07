'use client';

import { useState } from 'react';

import { Button } from '@/components/ui/button';
import type { MemberOption } from '@/components/ui/member-picker';

import { CommentForm } from './comment-form';
import type { CommentView } from './model';
import { RemoveCommentDialog } from './remove-comment-dialog';
import styles from './record-comments.module.css';

export function CommentItem({
  comment,
  people,
  bodyMax,
  onChanged,
}: {
  comment: CommentView;
  people: readonly MemberOption[];
  bodyMax: number;
  onChanged: () => void;
}) {
  const [editing, setEditing] = useState(false);
  return (
    <>
      <div className={styles.head}>
        <strong>{comment.authorName}</strong>
        <span className={styles.when}>{comment.createdLabel}</span>
        {comment.edited && !comment.removed ? <span className={styles.muted}>edited</span> : null}
      </div>
      {comment.removed ? (
        <p className={styles.muted}>Removed by {comment.removedByName ?? 'Unknown user'}</p>
      ) : editing ? (
        <CommentForm
          mode="edit"
          comment={comment}
          people={people}
          bodyMax={bodyMax}
          attachmentsMax={0}
          onDone={() => {
            setEditing(false);
            onChanged();
          }}
          onCancel={() => setEditing(false)}
        />
      ) : (
        <>
          <p className={styles.body}>{comment.body}</p>
          {comment.attachments.length > 0 ? (
            <ul className={styles.files}>
              {comment.attachments.map((a) => (
                <li key={a.documentId}>
                  <span>{a.filename}</span>
                  <span className={styles.muted}>{a.sizeLabel}</span>
                  <a href={a.href} aria-label={`Download ${a.filename}`}>
                    Download
                  </a>
                </li>
              ))}
            </ul>
          ) : null}
          <div className={styles.actions}>
            {comment.canEdit ? (
              <Button variant="ghost" size="small" onClick={() => setEditing(true)}>
                Edit
              </Button>
            ) : null}
            {comment.canRemove ? (
              <RemoveCommentDialog comment={comment} onDone={onChanged} />
            ) : null}
          </div>
        </>
      )}
    </>
  );
}
