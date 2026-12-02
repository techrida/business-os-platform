import styles from './supply-type-picker.module.css';
import { SUPPLY_TYPES, type SupplyType } from '@bos/contracts';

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
      {SUPPLY_TYPES.map((type) => (
        <label key={type}>
          <input
            type="radio"
            name="supplyType"
            required
            value={type}
            checked={value === type}
            onChange={() => onChange(type)}
          />
          <span>{supplyLabels[type]}</span>
        </label>
      ))}
      {error && <p role="alert">{error}</p>}
    </fieldset>
  );
}
