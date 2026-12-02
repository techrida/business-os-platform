// SPDX-License-Identifier: AGPL-3.0-only
// Zero trimming for digit strings from callers. These are index loops, not `/^0+/` or `/0+$/`: a
// regex retries an unanchored run of zeros from every position, which is quadratic on long input.

/** `digits` without its leading `'0'` characters. */
export const trimLeadingZeros = (digits: string): string => {
  let start = 0;
  while (start < digits.length && digits.charCodeAt(start) === 48) start += 1;
  return digits.slice(start);
};

/** `digits` without its trailing `'0'` characters. */
export const trimTrailingZeros = (digits: string): string => {
  let end = digits.length;
  while (end > 0 && digits.charCodeAt(end - 1) === 48) end -= 1;
  return digits.slice(0, end);
};
