import type { InkBackup, InkSection, Stroke } from './schema';

export const emptyInk: InkSection = { strokes: [], deleted: [] };
const version = (stroke: Stroke) => stroke.updatedAt ?? stroke.t;

function newer(candidate: Stroke, existing: Stroke) {
  if (candidate === existing) return false;
  if (version(candidate) !== version(existing)) return version(candidate) > version(existing);
  // A tie between edits from different devices must converge regardless of import order.
  const inkKey = (stroke: Stroke) => [stroke.t, stroke.anchor, stroke.tool, stroke.color, stroke.size, stroke.font, stroke.pts];
  return JSON.stringify(inkKey(candidate)) > JSON.stringify(inkKey(existing));
}

export function mergeInk(first: InkSection, second: InkSection): InkSection {
  const deleted = [...new Set([...first.deleted, ...second.deleted])].sort();
  const tombstones = new Set(deleted);
  const strokes = new Map<string, Stroke>();
  for (const stroke of [...first.strokes, ...second.strokes]) {
    if (tombstones.has(stroke.id)) continue;
    const previous = strokes.get(stroke.id);
    if (!previous || newer(stroke, previous)) strokes.set(stroke.id, stroke);
  }
  return {
    deleted,
    strokes: [...strokes.values()].sort((a, b) => a.t - b.t || a.id.localeCompare(b.id)),
  };
}

export type BackupStamp = Record<string, Record<string, number | 'deleted'>>;

export function backupStamp(sections: InkBackup['sections']): BackupStamp {
  return Object.fromEntries(Object.entries(sections).map(([id, section]) => [
    id,
    Object.fromEntries([
      ...section.strokes.map(stroke => [stroke.id, version(stroke)]),
      ...section.deleted.map(strokeId => [strokeId, 'deleted']),
    ]),
  ]));
}

export function countPending(stamp: BackupStamp, previous: BackupStamp) {
  let count = 0;
  for (const [section, ids] of Object.entries(stamp)) {
    for (const [id, value] of Object.entries(ids)) {
      const old = previous[section]?.[id];
      if (old !== value && !(value === 'deleted' && old === undefined)) count++;
    }
  }
  return count;
}
