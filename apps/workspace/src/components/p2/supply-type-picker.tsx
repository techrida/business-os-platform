import { Radio, RadioGroup } from '@/components/ui/checkbox';
import styles from './supply-type-picker.module.css';
import type { SupplyType } from '@bos/contracts';
import { SUPPLY_TYPES } from '@bos/contracts/constants';

export const supplyLabels = { goods: 'Goods', service: 'Services', mixed: 'Goods and services' };

export function SupplyTypePicker({
  value,
  onChange,
  error,
}: {
  value: SupplyType | '';
  onChange: (value: SupplyType) => void;
  error?: string | undefined;
}) {
  return (
    <fieldset className={styles.group}>
      <legend>Supply type</legend>
      <RadioGroup
        neutral
        name="supplyType"
        aria-label="Supply type"
        required
        value={value}
        onValueChange={(next) => {
          const type = SUPPLY_TYPES.find((item) => item === next);
          if (type) onChange(type);
        }}
      >
        {SUPPLY_TYPES.map((type) => (
          <label key={type}>
            <Radio value={type} />
            <span>{supplyLabels[type]}</span>
          </label>
        ))}
      </RadioGroup>
      {error && <p role="alert">{error}</p>}
    </fieldset>
  );
}
