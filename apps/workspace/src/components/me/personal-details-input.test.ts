import { describe, expect, it } from 'vitest';

import { parsePersonalDetails } from './personal-details-input';

function form(values: Record<string, string>): FormData {
  const data = new FormData();
  data.set('employeeId', '11111111-1111-4111-8111-111111111111');
  data.set('expectedVersion', '3');
  for (const [name, value] of Object.entries(values)) data.set(name, value);
  return data;
}

describe('parsePersonalDetails', () => {
  it('empty fields become null and a full address is kept', () => {
    expect(
      parsePersonalDetails(
        form({ gender: '', dateOfBirth: '', personalEmail: ' ', personalPhone: '' }),
      ),
    ).toEqual({
      ok: true,
      personal: {
        gender: null,
        dateOfBirth: null,
        personalEmail: null,
        personalPhone: null,
        currentAddress: null,
        permanentAddress: null,
        emergencyContact: null,
      },
    });

    expect(
      parsePersonalDetails(
        form({
          gender: 'female',
          dateOfBirth: '1995-04-12',
          personalEmail: 'anita@example.com',
          personalPhone: ' +977 9800000000 ',
          currentLine1: 'Ward 4, Jhamsikhel',
          currentMunicipality: 'Lalitpur',
          currentDistrict: 'Lalitpur',
          currentProvince: 'Bagmati',
          currentCountry: '',
          permanentLine1: 'Main road',
          permanentLine2: 'Near the temple',
          permanentCountry: 'IN',
          emergencyName: 'Ram Break',
          emergencyRelationship: 'Brother',
          emergencyPhone: '9811111111',
        }),
      ),
    ).toEqual({
      ok: true,
      personal: {
        gender: 'female',
        dateOfBirth: '1995-04-12',
        personalEmail: 'anita@example.com',
        personalPhone: '+977 9800000000',
        currentAddress: {
          line1: 'Ward 4, Jhamsikhel',
          line2: null,
          municipality: 'Lalitpur',
          district: 'Lalitpur',
          province: 'Bagmati',
          country: 'NP',
        },
        permanentAddress: {
          line1: 'Main road',
          line2: 'Near the temple',
          municipality: null,
          district: null,
          province: null,
          country: 'IN',
        },
        emergencyContact: { name: 'Ram Break', relationship: 'Brother', phone: '9811111111' },
      },
    });
  });

  it('a half-filled address or emergency contact is refused with its message', () => {
    // A country alone (the picker always posts one) is not an address.
    expect(parsePersonalDetails(form({ currentCountry: 'NP' }))).toMatchObject({ ok: true });

    const result = parsePersonalDetails(
      form({
        currentMunicipality: 'Lalitpur',
        permanentLine2: 'Flat 2',
        emergencyName: 'Ram Break',
        emergencyPhone: '9811111111',
        gender: 'robot',
      }),
    );
    expect(result).toEqual({
      ok: false,
      message: 'Check the highlighted fields.',
      fieldErrors: {
        currentLine1: 'Enter the first line, or clear the whole address.',
        permanentLine1: 'Enter the first line, or clear the whole address.',
        emergencyName: 'Fill in name, relationship and phone, or leave all three empty.',
        gender: 'Choose one of the options.',
      },
    });
  });

  it('a bad email is refused', () => {
    expect(parsePersonalDetails(form({ personalEmail: 'not-an-email' }))).toEqual({
      ok: false,
      message: 'Check the highlighted fields.',
      fieldErrors: { personalEmail: 'Check this value.' },
    });
  });
});
