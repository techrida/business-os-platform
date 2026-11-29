// The normal-load people: one administrator who saves the tenant-wide settings for the whole run, so each settings
// save gets enough samples to grade, and `staff - 1` people working through the rest of the mix.
export function normalScenarios(staff, duration) {
  if (!(Number.isInteger(staff) && staff >= 2 && staff <= 50))
    throw new Error('Set K6_STAFF to a whole number between 2 and 50');
  const person = { executor: 'constant-vus', duration, gracefulStop: '300s' };
  return {
    staff: { ...person, vus: staff - 1, exec: 'work' },
    settings: { ...person, vus: 1, exec: 'administer' },
  };
}
