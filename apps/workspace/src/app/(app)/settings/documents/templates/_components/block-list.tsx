'use client';

import {
  BODYLESS_BLOCK_KEYS,
  QUOTATION_TEMPLATE_BLOCK_KEYS,
  type DocumentTemplateType,
  type MergeField,
  type TemplateBlock,
} from '@bos/contracts';
import { useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Field, Input, Select, Textarea } from '@/components/ui/field';

import { InsertFieldMenu } from './insert-field-menu';
import { BODYLESS_NOTES, QUOTATION_BLOCK_NAMES } from './labels';
import styles from './templates.module.css';

const FIXED_QUOTATION_BLOCKS: ReadonlySet<string> = new Set(['line_table', 'totals', 'signature']);
const MAX_CONTRACT_BLOCKS = 40;

type Caret = { start: number; end: number };

/** The ordered text blocks of a template: rename, rewrite, show or hide, reorder, remove, add. */
export function BlockList({
  documentType,
  blocks,
  fields,
  badFields,
  disabled,
  onChange,
}: {
  documentType: DocumentTemplateType;
  blocks: readonly TemplateBlock[];
  fields: readonly MergeField[];
  badFields: readonly string[];
  disabled: boolean;
  onChange: (blocks: TemplateBlock[]) => void;
}) {
  const quotation = documentType === 'quotation';
  const listRef = useRef<HTMLOListElement>(null);
  const carets = useRef(new Map<string, Caret>());
  const missing = quotation
    ? QUOTATION_TEMPLATE_BLOCK_KEYS.filter((key) => !blocks.some((b) => b.key === key))
    : [];
  const [toAdd, setToAdd] = useState('');
  const chosen = missing.includes(toAdd as (typeof missing)[number]) ? toAdd : (missing[0] ?? '');

  const update = (index: number, patch: Partial<TemplateBlock>) =>
    onChange(blocks.map((b, i) => (i === index ? { ...b, ...patch } : b)));

  /** After React has drawn the new order, focus `selector` inside the item of block `key`. */
  const focusLater = (key: string, selector: string, caret?: number) =>
    requestAnimationFrame(() => {
      const items = [...(listRef.current?.children ?? [])] as HTMLElement[];
      const el = items.find((li) => li.dataset.key === key)?.querySelector<HTMLElement>(selector);
      el?.focus();
      if (caret !== undefined && el instanceof HTMLTextAreaElement) {
        el.setSelectionRange(caret, caret);
      }
    });

  const move = (index: number, by: -1 | 1) => {
    const next = [...blocks];
    const [block] = next.splice(index, 1);
    if (!block) return;
    next.splice(index + by, 0, block);
    onChange(next);
    focusLater(block.key, `[data-move="${by === -1 ? 'up' : 'down'}"]`);
  };

  const insertAt = (index: number, token: string) => {
    const block = blocks[index];
    if (!block) return;
    const caret = carets.current.get(block.key) ?? {
      start: block.body.length,
      end: block.body.length,
    };
    const body = block.body.slice(0, caret.start) + token + block.body.slice(caret.end);
    const after = caret.start + token.length;
    carets.current.set(block.key, { start: after, end: after });
    update(index, { body });
    focusLater(block.key, 'textarea', after);
  };

  const remember = (key: string, el: HTMLTextAreaElement) =>
    carets.current.set(key, { start: el.selectionStart, end: el.selectionEnd });

  const addBlock = () => {
    if (quotation) {
      if (chosen === '') return;
      onChange([
        ...blocks,
        { key: chosen, title: QUOTATION_BLOCK_NAMES[chosen] ?? chosen, body: '', shown: true },
      ]);
      setToAdd('');
      return;
    }
    const used = new Set(blocks.map((b) => b.key));
    let n = 1;
    while (used.has(`block_${n}`)) n += 1;
    onChange([...blocks, { key: `block_${n}`, title: '', body: '', shown: true }]);
  };

  return (
    <div className={styles.blocks}>
      <ol aria-label="Blocks" className={styles.blockList} ref={listRef}>
        {blocks.map((block, index) => {
          const legend = block.title.trim() || QUOTATION_BLOCK_NAMES[block.key] || block.key;
          const bodyless = quotation && BODYLESS_BLOCK_KEYS.has(block.key);
          const fixed = quotation && FIXED_QUOTATION_BLOCKS.has(block.key);
          const bad = badFields.find((key) => block.body.includes(`{{${key}}}`));
          return (
            <li key={block.key} data-key={block.key} className={styles.block}>
              <fieldset className={styles.blockSet}>
                <legend className={styles.blockLegend}>{legend}</legend>
                <Field label="Title">
                  {(control) => (
                    <Input
                      {...control}
                      value={block.title}
                      maxLength={120}
                      disabled={disabled}
                      onChange={(e) => update(index, { title: e.target.value })}
                    />
                  )}
                </Field>
                {bodyless ? (
                  <p className={styles.muted}>{BODYLESS_NOTES[block.key]}</p>
                ) : (
                  <div className={styles.bodyRow}>
                    <Field label="Body" error={bad ? `Unknown field: {{${bad}}}` : undefined}>
                      {(control) => (
                        <Textarea
                          {...control}
                          value={block.body}
                          rows={4}
                          maxLength={20000}
                          disabled={disabled}
                          onChange={(e) => {
                            update(index, { body: e.target.value });
                            remember(block.key, e.target);
                          }}
                          onSelect={(e) => remember(block.key, e.currentTarget)}
                          onKeyUp={(e) => remember(block.key, e.currentTarget)}
                          onClick={(e) => remember(block.key, e.currentTarget)}
                          onBlur={(e) => remember(block.key, e.currentTarget)}
                        />
                      )}
                    </Field>
                    <InsertFieldMenu
                      fields={fields}
                      onInsert={(token) => insertAt(index, token)}
                      disabled={disabled}
                    />
                  </div>
                )}
                <label className={styles.check}>
                  <Checkbox
                    checked={block.shown}
                    disabled={disabled}
                    onCheckedChange={(shown) => update(index, { shown })}
                  />
                  Show
                </label>
                <div className={styles.blockActions}>
                  <Button
                    variant="tertiary"
                    size="small"
                    data-move="up"
                    aria-label={`Move ${legend} up`}
                    disabled={disabled || index === 0}
                    onClick={() => move(index, -1)}
                  >
                    Move up
                  </Button>
                  <Button
                    variant="tertiary"
                    size="small"
                    data-move="down"
                    aria-label={`Move ${legend} down`}
                    disabled={disabled || index === blocks.length - 1}
                    onClick={() => move(index, 1)}
                  >
                    Move down
                  </Button>
                  {fixed ? null : (
                    <Button
                      variant="ghost"
                      size="small"
                      disabled={disabled || blocks.length <= 1}
                      onClick={() => onChange(blocks.filter((_, i) => i !== index))}
                    >
                      Remove block
                    </Button>
                  )}
                </div>
              </fieldset>
            </li>
          );
        })}
      </ol>
      {quotation ? (
        missing.length > 0 ? (
          <div className={styles.addRow}>
            <Field label="Block to add">
              {(control) => (
                <Select
                  {...control}
                  name="blockToAdd"
                  value={chosen}
                  disabled={disabled}
                  onChange={(e) => setToAdd(e.target.value)}
                  options={missing.map((key) => ({
                    value: key,
                    label: QUOTATION_BLOCK_NAMES[key] ?? key,
                  }))}
                />
              )}
            </Field>
            <Button variant="secondary" disabled={disabled} onClick={addBlock}>
              Add block
            </Button>
          </div>
        ) : null
      ) : (
        <div className={styles.addRow}>
          <Button
            variant="secondary"
            disabled={disabled || blocks.length >= MAX_CONTRACT_BLOCKS}
            onClick={addBlock}
          >
            Add block
          </Button>
        </div>
      )}
    </div>
  );
}
