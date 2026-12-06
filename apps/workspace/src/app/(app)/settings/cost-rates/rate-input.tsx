'use client';

import type { Currency } from '@bos/contracts';
import { RATE_LIMITS } from '@bos/contracts/constants';
import {
  canonicalAmount,
  fitsWhileTyping,
  groupDigits,
  plainAmount,
  withinLimits,
} from '@bos/locale';
import { useLayoutEffect, useRef, useState } from 'react';

import type { FieldControlProps } from '@/components/ui/field';
import { useNumberSystems } from '@/components/ui/number-system-context';
import styles from '@/components/ui/number-input.module.css';

export function RateInput({
  control,
  name,
  currency,
  required,
}: {
  control: FieldControlProps;
  name: string;
  currency: Currency;
  required: boolean;
}) {
  const systems = useNumberSystems();
  const [plain, setPlain] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const caret = useRef<number | null>(null);
  const [whole = '', fraction] = plain.split('.');
  const shown =
    (whole ? groupDigits(whole, systems[currency]) : '') +
    (fraction === undefined ? '' : '.' + fraction);
  const checked = withinLimits(plain, RATE_LIMITS);
  const currencyId = control.id + '-currency';

  useLayoutEffect(() => {
    if (caret.current !== null && input.current) {
      let offset = 0;
      let count = 0;
      while (offset < shown.length && count < caret.current) {
        if (shown[offset] !== ',') count++;
        offset++;
      }
      input.current.setSelectionRange(offset, offset);
    }
    caret.current = null;
  }, [shown]);

  return (
    <div className={styles.box} data-invalid={control['aria-invalid'] || undefined}>
      <span className={styles.affix} id={currencyId}>
        {currency}
      </span>
      <input
        {...control}
        aria-describedby={[control['aria-describedby'], currencyId].filter(Boolean).join(' ')}
        ref={input}
        className={styles.input}
        inputMode="decimal"
        required={required}
        placeholder="1,250.00"
        value={shown}
        onKeyDown={(event) => {
          if (event.key === ',') {
            event.preventDefault();
            return;
          }
          const box = event.currentTarget;
          const start = box.selectionStart;
          if (start === null || start !== box.selectionEnd) return;
          if (event.key === 'Backspace' && box.value[start - 1] === ',') {
            box.setSelectionRange(start - 1, start - 1);
          } else if (event.key === 'Delete' && box.value[start] === ',') {
            box.setSelectionRange(start + 1, start + 1);
          }
        }}
        onBlur={() => {
          if (!checked.ok) return;
          const [digits = '0', decimals = ''] = checked.value.split('.');
          setPlain(digits + '.' + decimals.padEnd(2, '0'));
        }}
        onChange={(event) => {
          const box = event.currentTarget;
          const native = event.nativeEvent as InputEvent;
          if (native.data?.includes(',') && native.inputType === 'insertText') return;
          const editing =
            native.inputType === 'insertText' || native.inputType?.startsWith('delete');
          const next = editing ? box.value.replaceAll(',', '') : plainAmount(box.value);
          if (!fitsWhileTyping(next, RATE_LIMITS)) return;
          const normalized = next.replace(/^0+(?=\d)/, '').replace(/^\.(?=\d)/, '0.');
          const before = box.value
            .slice(0, box.selectionStart ?? box.value.length)
            .replaceAll(',', '').length;
          caret.current = Math.max(0, before + normalized.length - next.length);
          setPlain(normalized);
        }}
      />
      <input
        type="hidden"
        name={name}
        value={checked.ok ? canonicalAmount(checked.value) : plain}
      />
    </div>
  );
}
