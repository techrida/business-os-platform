import type { SalesLineOptions, SupplyKind, SupplyType } from '@bos/contracts';
import { useState } from 'react';
import { fillFromDefault, type LineText, type TextField } from './sales-line-autofill';
import { Combobox, useExclusiveOpen } from '@/components/ui/combobox';
import { Field, Select } from '@/components/ui/field';

export type ClassificationProps = {
  options?: SalesLineOptions | null | undefined;
  supplyType?: SupplyType | '' | null | undefined;
};
export type LineClassification = LineText & { kind?: SupplyKind | null };

/** An HS code as the API stores it: digits only, whatever dots or spaces were typed. */
const hsDigits = (text: string) => text.replace(/[. ]/g, '');

export function LineClassificationFields({
  options,
  supplyType,
  line,
  change,
  error,
  suffix = '',
}: ClassificationProps & {
  line: LineClassification;
  change: (patch: Partial<LineClassification>) => void;
  error: (field: 'kind' | TextField) => string | undefined;
  suffix?: string;
}) {
  const menus = useExclusiveOpen();
  const [auto, setAuto] = useState<Partial<LineText>>({});
  const goods = supplyType === 'goods' || (supplyType === 'mixed' && line.kind === 'goods');
  function field(
    key: TextField,
    label: string,
    choices: { id: string; label: string; description?: string }[],
    placeholder: string,
  ) {
    function pick(value: string) {
      const patch = fillFromDefault(
        line,
        auto,
        options?.defaults ?? [],
        key,
        value,
        goods && options?.hsMode !== 'off',
      );
      const next = { ...auto, ...patch };
      delete next[key];
      setAuto(next);
      change(patch);
    }
    return (
      <Field
        label={label + suffix}
        optional={key === 'hsCode' && options?.hsMode !== 'required'}
        error={error(key)}
      >
        {(control) => (
          <Combobox
            id={control.id}
            label={label + suffix}
            required={key !== 'hsCode' || options?.hsMode === 'required'}
            describedBy={control['aria-describedby']}
            invalid={!!error(key)}
            name={key}
            placeholder={placeholder}
            maxLength={key === 'description' ? 500 : key === 'uom' ? 20 : undefined}
            options={choices.map((choice) => ({
              ...choice,
              searchText: choice.id,
              id: '=' + choice.id,
            }))}
            value={line[key] ? '=' + line[key] : ''}
            open={menus.isOpen(key)}
            onOpenChange={(open) => menus.setOpen(key, open)}
            keepOrder
            groupThreshold={Infinity}
            onChange={(id) => pick(id.slice(1))}
            addOption={{ onAdd: key === 'hsCode' ? (text) => pick(hsDigits(text)) : pick }}
            {...(key === 'hsCode' && { normalize: hsDigits })}
            inlineEdit={{
              text: line[key] ?? '',
              multiline: key === 'description',
              onType: (value) => {
                const next = { ...auto };
                delete next[key];
                setAuto(next);
                change({ [key]: value });
              },
            }}
          />
        )}
      </Field>
    );
  }
  const choices = (items: string[]) => items.map((id) => ({ id, label: id }));
  return (
    <>
      {field('description', 'Title', choices(options?.titles ?? []), 'Router')}
      {supplyType === 'mixed' && (
        <Field label={'Type' + suffix} error={error('kind')}>
          {(control) => (
            <Select
              {...control}
              required
              value={line.kind ?? ''}
              onChange={(e) => {
                const kind = e.target.value === 'goods' ? 'goods' : 'service';
                if (kind === 'service' || options?.hsMode === 'off') {
                  const next = { ...auto };
                  delete next.hsCode;
                  setAuto(next);
                  change({ kind, hsCode: null });
                  return;
                }
                const { hsCode } = fillFromDefault(
                  line,
                  auto,
                  options?.defaults ?? [],
                  'description',
                  line.description,
                  true,
                );
                if (hsCode !== undefined) setAuto({ ...auto, hsCode });
                change(hsCode === undefined ? { kind } : { kind, hsCode });
              }}
            >
              <option value="" disabled>
                Choose a type
              </option>
              <option value="goods">Goods</option>
              <option value="service">Service</option>
            </Select>
          )}
        </Field>
      )}
      {goods &&
        options?.hsMode !== 'off' &&
        field(
          'hsCode',
          'HS code',
          (options?.hsCodes ?? []).map((h) => ({
            id: h.code,
            label: h.display,
            description: h.description,
          })),
          '8517.62.00',
        )}
      {field('uom', 'Unit', choices(options?.units ?? []), 'pcs')}
    </>
  );
}
