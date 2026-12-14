import { idPattern } from './schema';

export const checklistPrefix = (trip: string) => `trip-guide/check/${trip}/`;

export function legacyChecklistLabel(key: string) {
  const match = /^([a-z][a-z0-9-]*)\/(\[.*\])\/(0|[1-9]\d*)$/s.exec(key);
  if (!match) return undefined;
  try {
    const parts: unknown = JSON.parse(match[2]);
    if (Array.isArray(parts) && parts.length === 2 && parts.every(value => typeof value === 'string') &&
        (!parts[0] || idPattern.test(parts[0]))) return parts[1] as string;
  } catch { /* An invalid legacy key has no reliable label. */ }
}
