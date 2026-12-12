import type { CompiledTrip } from '../content/types';
import { inkStore } from '../store/ink';
import { parseBackup, type InkBackup } from './schema';

const loads = new Map<string, Promise<InkBackup>>();

export function readPublishedInk(trip: CompiledTrip) {
  const path = trip.publishedInk;
  if (!path) return Promise.resolve();
  const previous = loads.get(path);
  if (previous) return previous;
  const request = (async () => {
    const response = await fetch(path, { signal: AbortSignal.timeout?.(10_000) });
    if (!response.ok) throw new Error('无法读取公开笔迹');
    return parseBackup(await response.text(), trip.meta.id);
  })().catch(error => {
    loads.delete(path);
    throw error;
  });
  loads.set(path, request);
  return request;
}

export async function loadPublishedInk(trip: CompiledTrip) {
  const backup = await readPublishedInk(trip);
  if (backup) inkStore.publish(backup);
}
