export function newestFirst<T extends { createdAt: string }>(rows: T[]) {
  return [...rows].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}
export const modeFor = (required: boolean) => (required ? 'required' : 'optional');
export const requiredFor = (mode: string) => mode === 'required';
export const conflictKind = (message: string) =>
  message.includes('already exists') ? 'duplicate' : 'stale';
export const lists = {
  titles: { label: 'Titles', fields: ['title'] },
  hs: { label: 'HS codes', fields: ['code', 'description'] },
  units: { label: 'Units', fields: ['code'] },
  defaults: { label: 'Line-item defaults', fields: ['title', 'hsCode', 'unit'] },
} as const;
export type List = keyof typeof lists;
