import { describe, expect, it } from 'vitest';
import { chooseAnchor, moveStroke, strokeCenter, type BlockBounds } from '../src/ink/anchor';
import { eraserTarget } from '../src/ink/eraser';
import { InkHistory } from '../src/ink/history';
import { backupStamp, countPending, emptyInk, mergeInk } from '../src/ink/merge';
import { decodePoints, encodePoints, makeBackup, newStrokeId, parseBackup, type Stroke } from '../src/ink/schema';

function stroke(fields: Partial<Stroke> = {}): Stroke {
  return {
    id: newStrokeId(), anchor: 'd1-notes', tool: 'pen', color: 'black', size: 4,
    font: 'song', t: 1_800_000_000_000, pts: [120, 150, 55, 1000, 340, 95], ...fields,
  };
}

const bounds = (id: string, top: number, bottom: number, depth = 1, left = 40, right = 760): BlockBounds =>
  ({ id, top, bottom, depth, left, right });

describe('块级锚定和笔画几何', () => {
  it('使用笔迹包围框中心和最内层块，分栏并列时按横坐标区分', () => {
    const blocks = [bounds('card', 80, 300), bounds('left', 105, 200, 2, 45, 390), bounds('right', 105, 200, 2, 400, 755)];
    const center = strokeCenter([[460, 111, .4], [490, 122, .6], [740, 155, .9]]);
    expect(center).toEqual({ x: 600, y: 133 });
    expect(chooseAnchor(center.x, center.y, blocks).id).toBe('right');
    expect(chooseAnchor(210, 133, blocks).id).toBe('left');
    expect(chooseAnchor(-80, 265, blocks).id).toBe('card');
  });

  it('间隙锚到上一个块，页面顶部保留单独锚点', () => {
    const blocks = [bounds('first', 80, 120), bounds('second', 180, 200)];
    expect(chooseAnchor(-50, 145, blocks).id).toBe('first');
    expect(chooseAnchor(10, 20, blocks)).toEqual({ id: '__top', top: 0 });
  });

  it('锚迁移保留笔迹形状，坐标以纸张左边和块顶部为参考', () => {
    const points = [[-20, 10, .42], [16, 24, .75]] as const;
    const source = stroke({ pts: encodePoints(points.map(point => [...point])) });
    const placed = moveStroke(source, { id: 'd1-am', top: 198 }, 170, 235);
    expect(placed.anchor).toBe('d1-am');
    expect(placed.id).toBe(source.id);
    expect(strokeCenter(decodePoints(placed.pts, 198))).toEqual({ x: 170, y: 235 });
    expect(strokeCenter(decodePoints(placed.pts, 278))).toEqual({ x: 170, y: 315 });
    expect(decodePoints(placed.pts).map(point => point[2])).toEqual([.42, .75]);
  });

  it('橡皮扫过长段时命中整笔，也能擦除单点', () => {
    const line = eraserTarget(stroke({ pts: encodePoints([[0, 0, .5], [100, 0, .5]]) }), 100);
    expect(line([50, 50], [50, 150])).toBe(true);
    expect(line([0, 140], [100, 140])).toBe(false);
    const dot = eraserTarget(stroke({ pts: encodePoints([[20, 20, .8]]) }), 100);
    expect(dot([29, 120], [29, 120])).toBe(true);
    expect(dot([36, 120], [36, 120])).toBe(false);
  });
});

describe('合并、备份和撤销', () => {
  it('同一笔只合并一次，删除记录可阻止旧备份恢复已擦除笔迹', () => {
    const original = stroke();
    const first = mergeInk(emptyInk, { strokes: [original], deleted: [] });
    const backup = parseBackup(JSON.stringify(makeBackup('jeju', { 'day-1': first })), 'jeju');
    expect(mergeInk(first, backup.sections['day-1'])).toEqual(first);
    const deleted = { strokes: [], deleted: [original.id] };
    expect(mergeInk(first, deleted)).toEqual(deleted);
    expect(mergeInk(deleted, first)).toEqual(deleted);
  });

  it('同 ID 修改采用较新版本，相同时间的不同修改不依赖导入顺序', () => {
    const original = stroke();
    const left = { strokes: [{ ...original, anchor: 'd1-am', updatedAt: original.t + 1 }], deleted: [] };
    const right = { strokes: [{ ...original, anchor: 'd1-pm', updatedAt: original.t + 1 }], deleted: [] };
    expect(mergeInk(left, right)).toEqual(mergeInk(right, left));
    expect(mergeInk({ strokes: [original], deleted: [] }, right)).toEqual(right);
  });

  it('拒绝格式错误、归属其他旅行或包含损坏点阵的备份', () => {
    const backup = makeBackup('japan', { 'day-1': { strokes: [stroke()], deleted: [] } });
    expect(() => parseBackup(JSON.stringify(backup), 'jeju')).toThrow('另一趟旅行');
    expect(() => parseBackup('{invalid', 'jeju')).toThrow('JSON');
    backup.sections['day-1'].strokes[0].pts = [4, 4, 101];
    expect(() => parseBackup(JSON.stringify(backup), 'japan')).toThrow('笔迹数据无效');
  });

  it('统计新增、迁移和对已备份笔迹的删除，并忽略未导出过的撤销笔迹', () => {
    const original = stroke();
    const b = stroke({ id: newStrokeId() });
    const c = stroke({ id: newStrokeId() });
    const previous = backupStamp({ 'day-1': { strokes: [original, b], deleted: [] } });
    const after = { 'day-1': { strokes: [{ ...original, updatedAt: original.t + 1 }], deleted: [b.id, c.id] } };
    expect(countPending(backupStamp(after), previous)).toBe(2);
    expect(countPending(backupStamp(after), backupStamp(after))).toBe(0);
  });

  it('连续撤销或重做画笔、迁移和整笔擦除，恢复笔迹仍遵守删除记录', () => {
    const history = new InkHistory();
    const original = stroke();
    let state = mergeInk(emptyInk, history.record([{ after: original }], emptyInk));
    const moved = { ...state.strokes[0], anchor: 'd1-am' };
    state = mergeInk(state, history.record([{ before: state.strokes[0], after: moved }], state));
    expect(state.strokes[0].anchor).toBe('d1-am');
    state = mergeInk(state, history.record([{ before: state.strokes[0] }], state));
    expect(state.strokes).toHaveLength(0);
    state = mergeInk(state, history.undo(state));
    expect(state.strokes[0].id).not.toBe(original.id);
    expect(state.strokes[0].anchor).toBe('d1-am');
    state = mergeInk(state, history.undo(state));
    expect(state.strokes[0].anchor).toBe('d1-notes');
    state = mergeInk(state, history.undo(state));
    expect(state.strokes).toHaveLength(0);
    state = mergeInk(state, history.redo(state));
    expect(state.strokes).toHaveLength(1);
    state = mergeInk(state, history.redo(state));
    expect(state.strokes[0].anchor).toBe('d1-am');
    state = mergeInk(state, history.redo(state));
    expect(state.strokes).toHaveLength(0);
    expect(state.deleted).toHaveLength(3);
  });

  it('整页清空可以一次撤销，一次新编辑会清除重做历史', () => {
    const history = new InkHistory();
    const first = stroke();
    const second = stroke();
    const ink = { strokes: [first, second], deleted: [] };
    const cleared = mergeInk(ink, history.record([{ before: first }, { before: second }], ink));
    expect(cleared.strokes).toEqual([]);
    const restored = mergeInk(cleared, history.undo(cleared));
    expect(restored.strokes).toHaveLength(2);
    expect(history.canRedo).toBe(true);
    history.record([{ after: stroke() }], restored);
    expect(history.canRedo).toBe(false);
  });
});
