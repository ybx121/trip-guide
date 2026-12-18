import assert from 'node:assert/strict';
import type { Page } from 'playwright';

export async function testLedgerPanel(a: Page, b: Page, loseResponse: () => void) {
  const panel = (page: Page) => page.locator('.synthetic-ledger');
  const see = (p: Page, value: string | RegExp) => panel(p).getByText(value, { exact: true }).waitFor();
  const click = (p: Page, name: string) => panel(p).getByRole('button', { name, exact: true }).click();
  const version = (p: Page, n: number) => see(p, new RegExp('^账本版本 ' + n + '( ·|$)'));
  const at = async (p: Page, n: number) => {
    await version(p, n);
    await see(p, '账本已同步');
  };
  const both = async (n: number) => Promise.all([a, b].map(p => at(p, n)));
  await Promise.all([a, b].map(p => click(p, '打开合成账本')));
  await both(0);
  loseResponse();
  await click(a, '新增餐费 ¥1.01');
  await both(1);
  await see(b, '餐费 · ¥1.01');
  await click(b, '新增交通 ¥1.01');
  await both(2);
  await see(a, '济州岛 · 已确认支出 ¥2.02');
  await click(a, '日本');
  await at(a, 0);
  await click(a, '新增餐费 ¥1.01');
  await at(a, 1);
  await click(a, '济州岛');
  await both(2);
  await b.context().setOffline(true);
  await see(b, '离线');
  await click(b, '餐费改为 ¥3.03');
  await see(b, /账本待上传 1 条/);
  await click(b, '删除交通');
  await click(b, '确认删除交通');
  await see(b, /账本待上传 2 条/);
  await b.reload();
  await b.getByRole('button', { name: '设置', exact: true }).click();
  await click(b, '打开合成账本');
  await see(b, /离线.*账本待上传 2 条/);
  await see(b, '待上传 · ¥3.03');
  await see(b, '待上传 · 删除交通');
  assert.equal(await panel(b).getByRole('button', { name: /模拟结清/ }).count(), 0);
  await click(a, '餐费改为 ¥57.78');
  await at(a, 3);
  await click(a, '交通改为 ¥3.03');
  await at(a, 4);
  await b.context().setOffline(false);
  await Promise.all([a, b].map(async p => {
    await version(p, 6);
    await see(p, /账本冲突待确认 2 项/);
    await see(p, '原值 ¥1.01 · 当前 ¥57.78 · 传入 ¥3.03');
    await see(p, '原值 ¥1.01 · 当前 ¥3.03 · 传入 删除交通');
    assert.equal(await panel(p).getByRole('button', { name: /模拟结清/ }).count(), 0);
  }));
  await click(a, '采用餐费 ¥3.03');
  await version(b, 7);
  await click(b, '采用删除交通');
  await both(8);
  for (const p of [a, b]) {
    await see(p, '交通 · 已删除');
    await see(p, '济州岛 · 已确认支出 ¥3.03');
    await see(p, '甲应收 ¥3.02 · 乙应付 ¥1.51 · 丙应付 ¥1.51');
  }
  await click(a, '模拟结清 乙 → 甲 ¥1.51');
  await both(9);
  await see(b, '甲应收 ¥1.51 · 乙已平 · 丙应付 ¥1.51');
  await click(b, '撤销结清 乙 → 甲 ¥1.51');
  await both(10);
  await see(a, '已撤销 乙 → 甲 ¥1.51');
  await see(a, '甲应收 ¥3.02 · 乙应付 ¥1.51 · 丙应付 ¥1.51');
  await click(b, '日本');
  await at(b, 1);
  await see(b, '日本 · 已确认支出 ¥1.01');
  await see(b, '交通 · 尚未添加');
  await click(b, '济州岛');
  await both(10);
  await Promise.all([a, b].map(p => click(p, '收起合成账本')));
}
