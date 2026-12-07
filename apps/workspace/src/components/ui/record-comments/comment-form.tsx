'use client';

import { ALLOWED_MIME, MAX_UPLOAD_BYTES } from '@bos/contracts/constants';
import { useId, useRef, useState, type ChangeEvent, type FormEvent } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/field';
import { Icon } from '@/components/ui/icon';
import type { MemberOption } from '@/components/ui/member-picker';
import { SendInterrupted, sendFile } from '@/components/ui/send-file';
import { toast } from '@/components/ui/toast';
import { formatBytes, guessMime } from '@/lib/kernel-ui';

import { addCommentAction, editCommentAction } from './actions';
import { MentionPicker } from './mention-picker';
import { atTrigger, insertMention, mentionedIds, type CommentView } from './model';
import styles from './record-comments.module.css';

const ACCEPT = ALLOWED_MIME.join(',');

export type CommentFormProps =
  | {
      mode: 'add';
      subjectType: string;
      subjectId: string;
      people: readonly MemberOption[];
      bodyMax: number;
      attachmentsMax: number;
      onDone: () => void;
    }
  | {
      mode: 'edit';
      comment: CommentView;
      people: readonly MemberOption[];
      bodyMax: number;
      attachmentsMax: 0;
      onDone: () => void;
      onCancel: () => void;
    };

export function CommentForm(props: CommentFormProps) {
  const { people, bodyMax, attachmentsMax, onDone } = props;
  const id = useId();
  const errorId = `${id}-error`;
  const fileRef = useRef<HTMLInputElement>(null);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const [body, setBody] = useState(props.mode === 'edit' ? (props.comment.body ?? '') : '');
  const [picked, setPicked] = useState<{ id: string; name: string }[]>(
    props.mode === 'edit'
      ? props.comment.mentions.map((m) => ({ id: m.id, name: m.displayName }))
      : [],
  );
  const [pickerOpen, setPickerOpen] = useState(false);
  const [caret, setCaret] = useState(0);
  const [files, setFiles] = useState<File[]>([]);
  const [key, setKey] = useState(() => crypto.randomUUID());
  // The version the edit started from, kept for the whole session: a reload of the thread must not refresh it.
  const [startVersion] = useState(props.mode === 'edit' ? props.comment.version : 0);
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<{
    message: string;
    field?: 'body' | 'reason' | undefined;
  } | null>(null);
  const [uploadProblem, setUploadProblem] = useState<string | null>(null);

  function change(e: ChangeEvent<HTMLTextAreaElement>) {
    setBody(e.target.value);
    const pos = e.target.selectionStart ?? e.target.value.length;
    if (atTrigger(e.target.value, pos) && people.length > 0) {
      setCaret(pos);
      setPickerOpen(true);
    }
  }

  function pickFiles(e: ChangeEvent<HTMLInputElement>) {
    const chosen = Array.from(e.target.files ?? []);
    e.target.value = '';
    let message: string | null = null;
    const next = [...files];
    for (const file of chosen) {
      if (next.length >= attachmentsMax) break;
      if (file.size > MAX_UPLOAD_BYTES) {
        message = `${file.name} is larger than 25 MB.`;
        continue;
      }
      next.push(file);
    }
    setFiles(next);
    setUploadProblem(message);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    try {
      await send();
    } catch {
      setProblem({ message: 'The comment could not be sent. Try again.' });
      setPending(false);
    }
  }

  async function send() {
    setPending(true);
    setProblem(null);
    setUploadProblem(null);
    const mentionUserIds = mentionedIds(body, picked);
    const r =
      props.mode === 'add'
        ? await addCommentAction({
            subjectType: props.subjectType,
            subjectId: props.subjectId,
            body,
            mentionUserIds,
            idempotencyKey: key,
          })
        : await editCommentAction({
            id: props.comment.id,
            body,
            mentionUserIds,
            expectedVersion: startVersion,
            idempotencyKey: key,
          });
    if (!r.ok) {
      setProblem({ message: r.message, field: r.fieldError });
      setKey(r.nextKey);
      setPending(false);
      return;
    }
    if (props.mode === 'add' && files.length > 0) {
      const failed: string[] = [];
      for (const file of files) {
        try {
          const answer = await sendFile(
            `/api/comments/${encodeURIComponent(r.commentId)}/files`,
            file,
            {
              'content-type': guessMime(file.name, file.type),
              'x-file-name': encodeURIComponent(file.name),
            },
            () => {},
          ).done;
          if (answer.status !== 201) failed.push(file.name);
        } catch (err) {
          if (!(err instanceof SendInterrupted)) throw err;
          failed.push(file.name);
        }
      }
      if (failed.length > 0) {
        toast.error(`The comment was added, but these files did not upload: ${failed.join(', ')}.`);
      } else {
        toast.success('Comment added. Files appear once they pass the virus scan.');
      }
    }
    setBody('');
    setPicked([]);
    setFiles([]);
    setKey(crypto.randomUUID());
    setPending(false);
    onDone();
  }

  return (
    <form noValidate onSubmit={(e) => void submit(e)} className={styles.form}>
      <label htmlFor={id} className="sr-only">
        Comment
      </label>
      <Textarea
        ref={areaRef}
        id={id}
        name="body"
        rows={3}
        maxLength={bodyMax}
        placeholder="Write a comment. Type @ to mention someone."
        value={body}
        aria-invalid={problem?.field === 'body' ? true : undefined}
        aria-describedby={problem ? errorId : undefined}
        readOnly={pending}
        onChange={change}
      />
      {pickerOpen ? (
        <MentionPicker
          people={people}
          onPick={(p) => {
            const next = insertMention(body, caret, p.name);
            setBody(next.value);
            setPicked((old) => [...old, { id: p.id, name: p.name }]);
            setPickerOpen(false);
            const area = areaRef.current;
            if (area) {
              area.focus();
              area.setSelectionRange(next.caret, next.caret);
            }
          }}
          onClose={() => setPickerOpen(false)}
        />
      ) : null}
      {props.mode === 'add' ? (
        <>
          <input
            ref={fileRef}
            type="file"
            multiple
            accept={ACCEPT}
            className="sr-only"
            tabIndex={-1}
            aria-hidden="true"
            onChange={pickFiles}
          />
          {files.length > 0 ? (
            <ul className={styles.chips}>
              {files.map((file, i) => (
                <li key={`${file.name}-${i}`} className={styles.chip}>
                  <span>
                    {file.name} <span className={styles.muted}>{formatBytes(file.size)}</span>
                  </span>
                  <button
                    type="button"
                    aria-label={`Remove ${file.name}`}
                    onClick={() => setFiles((old) => old.filter((_, j) => j !== i))}
                  >
                    <Icon name="x" size={14} />
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </>
      ) : null}
      {problem ? (
        <Alert tone="error" role="alert" id={errorId}>
          {problem.message}
        </Alert>
      ) : null}
      {uploadProblem ? (
        <Alert tone="warning" role="status">
          {uploadProblem}
        </Alert>
      ) : null}
      <div className={styles.formActions}>
        {props.mode === 'add' ? (
          <>
            <Button type="submit" disabled={pending}>
              Add comment
            </Button>
            <Button
              variant="secondary"
              size="small"
              onClick={() => fileRef.current?.click()}
              disabled={files.length >= attachmentsMax || pending}
            >
              Attach file
            </Button>
          </>
        ) : (
          <>
            <Button type="submit" disabled={pending}>
              Save
            </Button>
            <Button variant="secondary" onClick={props.onCancel}>
              Cancel
            </Button>
          </>
        )}
      </div>
    </form>
  );
}
