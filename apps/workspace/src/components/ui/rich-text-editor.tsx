'use client';

import { richTextToHtml, richTextToPlain, sanitizeRichText } from '@bos/contracts';
import dynamic from 'next/dynamic';
import { useCallback, useState, type CSSProperties, type ReactElement } from 'react';

import { RichText } from './rich-text';
import styles from './rich-text-editor.module.css';

/** What the editor opens: rich text as it is, legacy plain text as escaped paragraphs. */
export function toEditorHtml(value: string | null | undefined): string {
  return richTextToHtml(value);
}

/**
 * What the editor reports: the editor's HTML rebuilt from the allow-list, and '' for a document
 * without words (an empty editor is an empty string, never '<p></p>' or an empty list).
 */
export function toStoredValue(html: string): string {
  const clean = sanitizeRichText(html);
  return richTextToPlain(clean).trim() === '' ? '' : clean;
}

/** The length the limit applies to: the words, not the markup. */
export function countRichTextChars(value: string | null | undefined): number {
  return richTextToPlain(value).length;
}

export const DEFAULT_MIN_HEIGHT = 'calc(8 * var(--line-height-body-small) + 20px)';

export interface RichTextEditorProps {
  id?: string | undefined;
  name?: string | undefined;
  value: string;
  onChange: (html: string) => void;
  maxChars: number;
  label?: string | undefined;
  'aria-labelledby'?: string | undefined;
  'aria-describedby'?: string | undefined;
  invalid?: boolean | undefined;
  disabled?: boolean | undefined;
  placeholder?: string | undefined;
  /** Height of the typing area before it grows; a number is pixels. Default: 8 lines. */
  minHeight?: string | number | undefined;
}

// tiptap is the largest client library, so the editor is its own chunk, fetched when a field mounts (two of the
// fields sit in dialogs, so there it loads when the dialog opens). This `import()` is the only path to it.
const Core = dynamic(() => import('./rich-text-editor-core').then((m) => m.RichTextEditorCore), {
  ssr: false,
  loading: () => null,
});

/**
 * Rich text field for wording such as terms (D31): paragraphs, bulleted and numbered lists, bold
 * and italic. `value` and `onChange` carry the stored form (sanitised HTML; '' when empty). A
 * `value` that is legacy plain text opens as paragraphs and is stored as HTML after the first
 * edit. The limit counts words (`richTextToPlain`), shows as "n / max" and turns to the error
 * colour with `aria-invalid` when passed; typing is not blocked, so pasted text is never cut.
 *
 *   <Field label="Terms">
 *     {(c) => <RichTextEditor {...c} name="terms" value={terms} onChange={setTerms} maxChars={2000} />}
 *   </Field>
 *
 * With `name` it also writes a hidden input, so a plain form post carries the value. Pass
 * `aria-labelledby` (Field does) or `label` to name the text box.
 *
 * Until the editor's chunk arrives the field shows the stored text read-only in a box of the same size, so the page
 * does not jump, and the hidden input is already there for a form posted early.
 */
export function RichTextEditor(props: RichTextEditorProps): ReactElement {
  const { name, value, maxChars, disabled, minHeight } = props;
  const [ready, setReady] = useState(false);
  const onReady = useCallback(() => setReady(true), []);
  const minHeightValue = typeof minHeight === 'number' ? `${minHeight}px` : minHeight;
  const scrollStyle = { '--rte-min-height': minHeightValue ?? DEFAULT_MIN_HEIGHT } as CSSProperties;

  return (
    <div aria-busy={ready ? undefined : 'true'}>
      {ready ? null : (
        <div className={styles.wrap}>
          <div className={styles.root} data-disabled={disabled ? '' : undefined}>
            <div className={styles.toolbar} aria-hidden="true">
              <span className={styles.toolSlot} />
            </div>
            <div className={styles.scroll} style={scrollStyle}>
              <div className={styles.content}>
                <RichText value={value} />
              </div>
            </div>
          </div>
          <div className={styles.footer}>
            <span className={styles.counter}>
              {countRichTextChars(value)} / {maxChars}
            </span>
          </div>
        </div>
      )}
      <div hidden={!ready}>
        <Core {...props} name={undefined} onReady={onReady} />
      </div>
      {name ? <input type="hidden" name={name} value={value} disabled={disabled} /> : null}
    </div>
  );
}
