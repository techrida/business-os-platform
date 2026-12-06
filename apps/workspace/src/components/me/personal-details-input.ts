import {
  EMPLOYEE_GENDERS,
  UpdateEmployeePersonalBodySchema,
  type EmergencyContact,
  type EmployeeAddress,
  type EmployeeGender,
} from '@bos/contracts';

// The form of "Edit personal details" (My record) into the `personal` body of `PATCH /v1/employees/:id/personal`.

export interface PersonalDetailsValues {
  gender: EmployeeGender | null;
  dateOfBirth: string | null;
  personalEmail: string | null;
  personalPhone: string | null;
  currentAddress: EmployeeAddress | null;
  permanentAddress: EmployeeAddress | null;
  emergencyContact: EmergencyContact | null;
}

/** The form field that shows a schema issue on a group: its first box. */
const FIELD_OF_GROUP: Readonly<Record<string, string>> = {
  currentAddress: 'currentLine1',
  permanentAddress: 'permanentLine1',
  emergencyContact: 'emergencyName',
};
const NEEDS_LINE1 = 'Enter the first line, or clear the whole address.';
const NEEDS_ALL_THREE = 'Fill in name, relationship and phone, or leave all three empty.';

export function parsePersonalDetails(
  form: FormData,
):
  | { ok: true; personal: PersonalDetailsValues }
  | { ok: false; message: string; fieldErrors: Record<string, string> } {
  const text = (name: string): string => {
    const value = form.get(name);
    return typeof value === 'string' ? value.trim() : '';
  };
  const orNull = (name: string): string | null => text(name) || null;
  const fieldErrors: Record<string, string> = {};

  const genderText = text('gender');
  const isGender = (EMPLOYEE_GENDERS as readonly string[]).includes(genderText);
  if (genderText !== '' && !isGender) fieldErrors.gender = 'Choose one of the options.';

  // The country picker always posts a country, so a country alone is an empty address.
  const address = (prefix: 'current' | 'permanent'): EmployeeAddress | null => {
    const line1 = text(`${prefix}Line1`);
    const others = ['Line2', 'Municipality', 'District', 'Province'].map((part) =>
      text(`${prefix}${part}`),
    );
    if (line1 === '') {
      if (others.some((part) => part !== '')) fieldErrors[`${prefix}Line1`] = NEEDS_LINE1;
      return null;
    }
    return {
      line1,
      line2: orNull(`${prefix}Line2`),
      municipality: orNull(`${prefix}Municipality`),
      district: orNull(`${prefix}District`),
      province: orNull(`${prefix}Province`),
      country: text(`${prefix}Country`) || 'NP',
    };
  };

  const contact = [text('emergencyName'), text('emergencyRelationship'), text('emergencyPhone')];
  let emergencyContact: EmergencyContact | null = null;
  if (contact.every((part) => part !== '')) {
    const [name = '', relationship = '', phone = ''] = contact;
    emergencyContact = { name, relationship, phone };
  } else if (contact.some((part) => part !== '')) {
    fieldErrors.emergencyName = NEEDS_ALL_THREE;
  }

  const personal: PersonalDetailsValues = {
    gender: isGender ? (genderText as EmployeeGender) : null,
    dateOfBirth: orNull('dateOfBirth'),
    personalEmail: orNull('personalEmail'),
    personalPhone: orNull('personalPhone'),
    currentAddress: address('current'),
    permanentAddress: address('permanent'),
    emergencyContact,
  };

  const checked = UpdateEmployeePersonalBodySchema.shape.personal.safeParse(personal);
  if (!checked.success) {
    for (const issue of checked.error.issues) {
      const first = String(issue.path[0] ?? '');
      fieldErrors[FIELD_OF_GROUP[first] ?? first] ??= 'Check this value.';
    }
  }

  if (Object.keys(fieldErrors).length > 0)
    return { ok: false, message: 'Check the highlighted fields.', fieldErrors };
  return { ok: true, personal };
}
