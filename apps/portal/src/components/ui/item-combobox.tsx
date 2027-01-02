'use client';

import { useMemo } from 'react';
import {
  ComboBox,
  Input as AriaInput,
  ListBox,
  ListBoxItem,
  Popover,
  useFilter,
} from 'react-aria-components';

import { Icon } from './icon';
import fieldStyles from '../portal/field.module.css';
import { dropdownPopoverProps, usePopoverContainer } from './popover-container';
import selectStyles from './select.module.css';
import { activityRecord, isActivityActive } from '@/lib/activity-bridge';
import styles from './item-combobox.module.css';

export interface ItemComboboxOption {
  id: string;
  label: string;
  detail?: string | undefined;
}

export interface ItemComboboxProps {
  options: readonly ItemComboboxOption[];
  /** The chosen option id, or null for a free-text custom item. */
  selectedKey: string | null;
  inputValue: string;
  onInputChange: (text: string) => void;
  onSelectionChange: (id: string | null) => void;
  placeholder?: string | undefined;
  disabled?: boolean | undefined;
  id?: string | undefined;
  'aria-labelledby'?: string | undefined;
  'aria-describedby'?: string | undefined;
  'aria-invalid'?: boolean | 'true' | 'false' | undefined;
  activity?: string | undefined;
}

/**
 * A combobox of known items that also accepts free text: the list opens on focus, narrows by the typed text, and
 * any other text is kept as a custom item. Built on React Aria's ComboBox (same popover and list as Select), so
 * arrow keys, type-ahead, Escape and the listbox ARIA come from the library.
 */
export function ItemCombobox({
  options,
  selectedKey,
  inputValue,
  onInputChange,
  onSelectionChange,
  placeholder,
  disabled,
  id,
  'aria-labelledby': ariaLabelledBy,
  'aria-describedby': ariaDescribedBy,
  'aria-invalid': ariaInvalid,
  activity,
}: ItemComboboxProps) {
  const { contains } = useFilter({ sensitivity: 'base' });
  const container = usePopoverContainer();
  const items = useMemo(() => [...options], [options]);
  const activityAttr = activity ? { 'data-activity': activity } : {};
  return (
    <ComboBox
      allowsCustomValue
      menuTrigger="focus"
      defaultFilter={contains}
      defaultItems={items}
      className={fieldStyles.field ?? ''}
      isDisabled={Boolean(disabled)}
      selectedKey={selectedKey}
      onSelectionChange={(key) => {
        const id = key === null ? null : String(key);
        if (activity !== undefined && isActivityActive()) {
          activityRecord('selection', id === null ? 'clear' : 'choose', {
            control: activity,
            detail: { choice: id === null ? 'clear' : 'choose' },
          });
        }
        onSelectionChange(id);
      }}
      inputValue={inputValue}
      onInputChange={onInputChange}
      {...(id ? { id } : {})}
      {...(ariaLabelledBy ? { 'aria-labelledby': ariaLabelledBy } : {})}
      {...(ariaDescribedBy ? { 'aria-describedby': ariaDescribedBy } : {})}
    >
      <AriaInput
        className={fieldStyles.control ?? ''}
        placeholder={placeholder ?? ''}
        {...activityAttr}
        {...(ariaInvalid === true || ariaInvalid === 'true' ? { 'aria-invalid': true } : {})}
      />
      <Popover className={selectStyles.popover ?? ''} {...dropdownPopoverProps(container)}>
        <ListBox className={selectStyles.list ?? ''}>
          {(item: ItemComboboxOption) => (
            <ListBoxItem id={item.id} textValue={item.label} className={selectStyles.item ?? ''}>
              {({ isSelected }) => (
                <>
                  <span className={selectStyles.label ?? ''}>{item.label}</span>
                  {item.detail ? <span className={styles.detail}>{item.detail}</span> : null}
                  {isSelected ? (
                    <Icon name="check" size={20} className={selectStyles.tick} />
                  ) : null}
                </>
              )}
            </ListBoxItem>
          )}
        </ListBox>
      </Popover>
    </ComboBox>
  );
}
