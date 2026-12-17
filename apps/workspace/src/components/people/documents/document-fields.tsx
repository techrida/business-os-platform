'use client';

import type { EmployeeDocumentTypeDto, EmployeeDocumentVisibility } from '@bos/contracts';
import type { RefObject } from 'react';

import { DatePicker } from '@/components/ui/date-picker';
import { Field, Select } from '@/components/ui/field';
import type { SelectHandle } from '@/components/ui/select';

import { EMPLOYEE_DOCUMENT_VISIBILITY_LABELS } from './labels';

export const PICK_VISIBILITY = 'Choose who can see this file';
const RESTRICTED_DEFAULT = 'This type is filed HR only by default. Choose who can see this file.';

/**
 * The visibility a newly chosen type starts on. A type that is filed HR only by default cannot be filed that way by a
 * caller without the restricted grant, so it stays unselected until the caller chooses one of the allowed views.
 */
export function defaultVisibilityFor(
  type: EmployeeDocumentTypeDto | undefined,
  canRestricted: boolean,
): EmployeeDocumentVisibility | '' {
  if (!type) return '';
  if (type.defaultVisibility === 'hr_only' && !canRestricted) return '';
  return type.defaultVisibility;
}

export function parseVisibility(value: string): EmployeeDocumentVisibility | '' {
  return value === 'hr_only' || value === 'shared_with_employee' ? value : '';
}

export interface DocumentMetadataFieldsProps {
  types: readonly EmployeeDocumentTypeDto[];
  docTypeId: string;
  onChooseType: (nextId: string) => void;
  typeLabel?: (type: EmployeeDocumentTypeDto) => string;
  visibility: EmployeeDocumentVisibility | '';
  onChooseVisibility: (next: string) => void;
  canRestricted: boolean;
  issuedOn: string;
  onIssuedOnChange: (next: string) => void;
  expiresOn: string;
  onExpiresOnChange: (next: string) => void;
  disabled: boolean;
  typeRef?: RefObject<SelectHandle | null>;
  visibilityRef?: RefObject<SelectHandle | null>;
}

export function DocumentMetadataFields({
  types,
  docTypeId,
  onChooseType,
  typeLabel = (type) => type.name,
  visibility,
  onChooseVisibility,
  canRestricted,
  issuedOn,
  onIssuedOnChange,
  expiresOn,
  onExpiresOnChange,
  disabled,
  typeRef,
  visibilityRef,
}: DocumentMetadataFieldsProps) {
  const chosenType = types.find((type) => type.id === docTypeId);
  const visibilityOptions = [
    {
      value: 'shared_with_employee',
      label: EMPLOYEE_DOCUMENT_VISIBILITY_LABELS.shared_with_employee,
    },
    ...(canRestricted
      ? [{ value: 'hr_only', label: EMPLOYEE_DOCUMENT_VISIBILITY_LABELS.hr_only }]
      : []),
  ];

  return (
    <>
      <Field label="Type">
        {(control) => (
          <Select
            {...control}
            ref={typeRef}
            name="docTypeId"
            value={docTypeId}
            onChange={(event) => onChooseType(event.target.value)}
            options={types.map((type) => ({ value: type.id, label: typeLabel(type) }))}
            disabled={disabled}
          />
        )}
      </Field>

      <Field
        label="Visibility"
        hint={
          chosenType?.defaultVisibility === 'hr_only' && !canRestricted
            ? RESTRICTED_DEFAULT
            : undefined
        }
      >
        {(control) => (
          <Select
            {...control}
            ref={visibilityRef}
            name="visibility"
            value={visibility}
            onChange={(event) => onChooseVisibility(event.target.value)}
            required
            options={[{ value: '', label: PICK_VISIBILITY }, ...visibilityOptions]}
            disabled={disabled}
          />
        )}
      </Field>

      <Field label="Issued" optional>
        {(control) => (
          <DatePicker
            {...control}
            name="issuedOn"
            value={issuedOn}
            onChange={onIssuedOnChange}
            validation="aria"
            disabled={disabled}
          />
        )}
      </Field>

      {chosenType?.tracksExpiry ? (
        <Field label="Expires" optional>
          {(control) => (
            <DatePicker
              {...control}
              name="expiresOn"
              value={expiresOn}
              onChange={onExpiresOnChange}
              validation="aria"
              disabled={disabled}
            />
          )}
        </Field>
      ) : null}
    </>
  );
}
