'use client';

import type { ApprovalFact, Condition, ConditionOp } from '@bos/contracts';
import { useId, type ReactElement } from 'react';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Field, Input, Select } from '@/components/ui/field';
import { DecimalInput, MoneyInput, PercentInput } from '@/components/ui/number-input';

import {
  BOOLEAN_OP_LABEL,
  CONDITION_OP_LABEL,
  MAX_GROUP_DEPTH,
  OPS_BY_KIND,
  builderFacts,
  changeLeafOp,
  defaultLeaf,
  newLeaf,
  type ConditionLeaf,
} from './condition-form';
import styles from './editor.module.css';

/**
 * Edits one rule's condition as rows of "fact, comparison, value", with "all of these" / "any of these" groups.
 * `value` must be a condition the builder can show (conditionFits is null); the editor shows any other as text.
 * `onChange` receives the whole new condition every time.
 */
export function RuleBuilder({
  documentType,
  facts,
  value,
  onChange,
}: {
  documentType: string;
  facts: readonly ApprovalFact[];
  value: Condition;
  onChange: (next: Condition) => void;
}): ReactElement {
  const usable = builderFacts(facts);
  const titleId = useId();
  return (
    <div
      role="group"
      aria-labelledby={titleId}
      className={styles.subgroup}
      data-document-type={documentType}
    >
      <p id={titleId} className={styles.subgroupTitle}>
        When
      </p>
      <ConditionNode node={value} depth={0} position={0} facts={usable} onChange={onChange} />
    </div>
  );
}

/** A new condition row. The editor shows the builder only when the document type has a fact to test. */
function freshLeaf(facts: readonly ApprovalFact[]): ConditionLeaf {
  const leaf = newLeaf(facts);
  if (leaf === null)
    throw new Error('The rule builder needs at least one fact a condition can test');
  return leaf;
}

function ConditionNode({
  node,
  depth,
  position,
  facts,
  onChange,
  onRemove,
}: {
  node: Condition;
  depth: number;
  position: number;
  facts: readonly ApprovalFact[];
  onChange: (next: Condition) => void;
  onRemove?: (() => void) | undefined;
}): ReactElement {
  if ('field' in node) {
    return (
      <>
        <LeafRow leaf={node} facts={facts} onChange={onChange} />
        {onRemove ? (
          <div className={styles.rowActions}>
            <Button size="small" variant="secondary" onClick={onRemove}>
              Remove<span className="sr-only"> condition {position + 1}</span>
            </Button>
          </div>
        ) : null}
        {depth === 0 ? (
          <div className={styles.addRow}>
            <Button
              size="small"
              variant="secondary"
              onClick={() => onChange({ all: [node, freshLeaf(facts)] })}
            >
              Add condition
            </Button>
          </div>
        ) : null}
      </>
    );
  }
  const match = 'all' in node ? 'all' : 'any';
  const children = 'all' in node ? node.all : node.any;
  const group = (next: Condition[]): Condition => (match === 'all' ? { all: next } : { any: next });
  return (
    <div
      className={depth === 0 ? styles.rows : styles.conditionGroup}
      role="group"
      aria-label={depth === 0 ? 'Conditions' : `Group ${position + 1}`}
    >
      <Field label="Match">
        {(control) => (
          <Select
            {...control}
            value={match}
            onChange={(e) =>
              onChange(e.target.value === 'all' ? { all: children } : { any: children })
            }
          >
            <option value="all">all of these</option>
            <option value="any">any of these</option>
          </Select>
        )}
      </Field>
      {children.map((child, j) => (
        <ConditionNode
          key={j}
          node={child}
          depth={depth + 1}
          position={j}
          facts={facts}
          onChange={(c) => onChange(group(children.map((old, n) => (n === j ? c : old))))}
          onRemove={
            children.length > 1
              ? () => onChange(group(children.filter((_, n) => n !== j)))
              : undefined
          }
        />
      ))}
      <div className={styles.addRow}>
        <Button
          size="small"
          variant="secondary"
          onClick={() => onChange(group([...children, freshLeaf(facts)]))}
        >
          Add condition
        </Button>
        {depth < MAX_GROUP_DEPTH ? (
          <Button
            size="small"
            variant="secondary"
            onClick={() => onChange(group([...children, { all: [freshLeaf(facts)] }]))}
          >
            Add group
          </Button>
        ) : null}
        {onRemove ? (
          <Button size="small" variant="secondary" onClick={onRemove}>
            Remove group<span className="sr-only"> {position + 1}</span>
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function LeafRow({
  leaf,
  facts,
  onChange,
}: {
  leaf: ConditionLeaf;
  facts: readonly ApprovalFact[];
  onChange: (next: Condition) => void;
}): ReactElement {
  const valuesId = useId();
  const fact = facts.find((f) => f.key === leaf.field);
  if (fact === undefined)
    throw new Error(`The fact "${leaf.field}" is not in the rule builder's list`);
  const values = Array.isArray(leaf.value) ? leaf.value : [];
  const options = fact.options ?? [];

  const valueControl = (): ReactElement => {
    switch (fact.kind) {
      case 'money':
        return (
          <Field label="Amount">
            {(control) => (
              <MoneyInput
                {...control}
                currency="NPR"
                value={String(leaf.value)}
                onValueChange={(plain) => onChange({ ...leaf, value: plain })}
              />
            )}
          </Field>
        );
      case 'number':
        return (
          <Field label="Number">
            {(control) => (
              <DecimalInput
                {...control}
                intDigits={9}
                scale={4}
                value={String(leaf.value)}
                onValueChange={(plain) => onChange({ ...leaf, value: plain })}
              />
            )}
          </Field>
        );
      case 'percent':
        return (
          <Field label="Percent">
            {(control) => (
              <PercentInput
                {...control}
                value={String(leaf.value)}
                onValueChange={(plain) => onChange({ ...leaf, value: plain })}
              />
            )}
          </Field>
        );
      case 'boolean':
        return (
          <Field label="Value">
            {(control) => (
              <Select
                {...control}
                value={String(leaf.value)}
                onChange={(e) => onChange({ ...leaf, value: e.target.value === 'true' })}
              >
                <option value="true">Yes</option>
                <option value="false">No</option>
              </Select>
            )}
          </Field>
        );
      case 'text':
        return (
          <Field label="Value">
            {(control) => (
              <Input
                {...control}
                value={String(leaf.value)}
                maxLength={200}
                autoComplete="off"
                onChange={(e) => onChange({ ...leaf, value: e.target.value })}
              />
            )}
          </Field>
        );
      case 'choice':
      case 'user':
        if (leaf.op === 'in') {
          return (
            <div role="group" aria-labelledby={valuesId}>
              <p id={valuesId} className={styles.subgroupTitle}>
                Values
              </p>
              {options.map((o) => (
                <label key={o.value} className={styles.check}>
                  <Checkbox
                    className={styles.checkBox}
                    checked={values.includes(o.value)}
                    onCheckedChange={(on) =>
                      onChange({
                        ...leaf,
                        value: options
                          .filter((x) => (x.value === o.value ? on : values.includes(x.value)))
                          .map((x) => x.value),
                      })
                    }
                  />
                  {o.label}
                </label>
              ))}
            </div>
          );
        }
        return (
          <Field label="Value">
            {(control) => (
              <Select
                {...control}
                value={String(leaf.value)}
                onChange={(e) => onChange({ ...leaf, value: e.target.value })}
              >
                {options.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        );
    }
  };

  return (
    <div className={styles.grid}>
      <Field label="Fact">
        {(control) => (
          <Select
            {...control}
            value={leaf.field}
            onChange={(e) => {
              const next = facts.find((f) => f.key === e.target.value);
              if (next !== undefined) onChange(defaultLeaf(next));
            }}
          >
            {facts.map((f) => (
              <option key={f.key} value={f.key}>
                {f.label}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <Field label="Comparison">
        {(control) => (
          <Select
            {...control}
            value={leaf.op}
            onChange={(e) => onChange(changeLeafOp(leaf, e.target.value as ConditionOp))}
          >
            {OPS_BY_KIND[fact.kind].map((op) => (
              <option key={op} value={op}>
                {fact.kind === 'boolean'
                  ? BOOLEAN_OP_LABEL[op as 'eq' | 'neq']
                  : CONDITION_OP_LABEL[op]}
              </option>
            ))}
          </Select>
        )}
      </Field>
      {valueControl()}
    </div>
  );
}
