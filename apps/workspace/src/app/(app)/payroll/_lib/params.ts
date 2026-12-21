export function parseNameValueLines(
  text: string,
): { ok: true; value: Record<string, string> } | { ok: false; line: number } {
  const value: Record<string, string> = {};
  const lines = text.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    if (line.trim() === '') continue;
    const match = /^\s*([a-z][a-z0-9_]*)\s*=\s*(\S(?:.*\S)?)\s*$/.exec(line);
    if (match === null) return { ok: false, line: index + 1 };
    const name = match[1] ?? '';
    const raw = match[2] ?? '';
    if (Object.hasOwn(value, name)) return { ok: false, line: index + 1 };
    value[name] = raw;
  }
  return { ok: true, value };
}

export function nameValueLines(value: Readonly<Record<string, string>>): string {
  return Object.keys(value)
    .map((key) => `${key} = ${value[key] ?? ''}`)
    .join('\n');
}
