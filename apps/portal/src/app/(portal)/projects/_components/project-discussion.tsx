'use client';

import { PortalProjectCommentSchema, type PortalProjectComment } from '@bos/contracts';
import { formatKathmandu } from '@bos/locale';
import { useRef, useState, type FormEvent } from 'react';

import { Alert } from '@/components/portal/alert';
import { Field, Textarea } from '@/components/portal/field';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';

import { postProject, projectWriteKey } from './project-write';
import s from './project.module.css';

export function ProjectDiscussion({
  projectId,
  comments,
  canComment,
  onPosted,
}: {
  projectId: string;
  comments: PortalProjectComment[];
  canComment: boolean;
  onPosted: (item: PortalProjectComment) => void;
}) {
  const [body, setBody] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  const keyFor = useRef(projectWriteKey());
  async function post(event: FormEvent) {
    event.preventDefault();
    if (!body.trim() || pending.current) return;
    pending.current = true;
    setSaving(true);
    setError('');
    try {
      const payload = { body: body.trim() };
      const result = await postProject(
        `/api/projects/${projectId}/comments`,
        payload,
        PortalProjectCommentSchema,
        keyFor.current(payload),
      );
      onPosted(result);
      setBody('');
      keyFor.current = projectWriteKey();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The comment could not be posted.');
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }
  return (
    <div className={s.stack}>
      <h2>Discussion</h2>
      {!comments.length && <EmptyState headingLevel={3} title="No comments yet" />}
      {comments
        .toSorted((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
        .map((item) => (
          <Card key={item.id} as="article" className={s.record}>
            <div className={s.heading}>
              <div className={s.inline}>
                <strong>{item.authorName}</strong>
                <Badge>{item.authorKind === 'customer' ? 'Customer' : 'Team'}</Badge>
              </div>
              <time className={s.secondary} dateTime={item.createdAt}>
                {formatKathmandu(new Date(item.createdAt), 'datetime')}
              </time>
            </div>
            <p className={s.body}>{item.body}</p>
          </Card>
        ))}
      {canComment && (
        <form className={s.stack} noValidate onSubmit={(event) => void post(event)}>
          <Field label="Comment">
            {(control) => (
              <Textarea
                {...control}
                required
                maxLength={10000}
                disabled={saving}
                value={body}
                onChange={(event) => setBody(event.target.value)}
              />
            )}
          </Field>
          {error && (
            <Alert tone="error" role="alert">
              {error}
            </Alert>
          )}
          <div>
            <Button type="submit" disabled={saving || !body.trim()}>
              {saving ? 'Posting…' : 'Post comment'}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
