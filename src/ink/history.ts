import { emptyInk } from './merge';
import { newStrokeId, type InkSection, type Stroke } from './schema';

type Change = { before?: Stroke; after?: Stroke };
type Edit = Array<Change & { key: string }>;
const maxHistory = 100;

export class InkHistory {
  private past: Edit[] = [];
  private future: Edit[] = [];
  private currentIds = new Map<string, string>();
  private originalIds = new Map<string, string>();

  get canUndo() { return this.past.length > 0; }
  get canRedo() { return this.future.length > 0; }

  clear() {
    this.past = [];
    this.future = [];
    this.currentIds.clear();
    this.originalIds.clear();
  }

  record(changes: Change[], section: InkSection) {
    const edit = changes.flatMap(change => {
      const id = (change.before ?? change.after)?.id;
      return id ? [{ ...change, key: this.originalIds.get(id) ?? id }] : [];
    });
    if (!edit.length) return emptyInk;
    this.future = [];
    this.past.push(edit);
    if (this.past.length > maxHistory) this.past.shift();
    return this.apply(edit, section, 'after');
  }

  undo(section: InkSection) {
    const edit = this.past.pop();
    if (!edit) return emptyInk;
    this.future.push(edit);
    return this.apply(edit, section, 'before');
  }

  redo(section: InkSection) {
    const edit = this.future.pop();
    if (!edit) return emptyInk;
    this.past.push(edit);
    return this.apply(edit, section, 'after');
  }

  private apply(edit: Edit, section: InkSection, direction: keyof Change): InkSection {
    const current = new Map(section.strokes.map(stroke => [stroke.id, stroke]));
    const deleted = new Set(section.deleted);
    const patch: InkSection = { strokes: [], deleted: [] };
    for (const change of edit) {
      const id = this.currentIds.get(change.key) ?? change.key;
      const active = current.get(id);
      const desired = change[direction];
      if (!desired) {
        if (active) patch.deleted.push(id);
        continue;
      }
      // Undo of an erasure needs a fresh ID so old backups cannot revive a deleted ID.
      const nextId = deleted.has(id) ? newStrokeId() : id;
      this.currentIds.set(change.key, nextId);
      this.originalIds.set(nextId, change.key);
      patch.strokes.push({
        ...desired, id: nextId,
        updatedAt: Math.max(Date.now(), (active?.updatedAt ?? active?.t ?? 0) + 1, (desired.updatedAt ?? desired.t) + 1),
      });
    }
    return patch;
  }
}
