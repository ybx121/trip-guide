import { describe, expect, it } from 'vitest';
import { serialize } from 'parse5';
import { compileMarkdown } from '../src/content/markdown';
import { tripSchema } from '../src/content/schema';

const trip = tripSchema.parse({
  id: 'sample', name: '测试', locale: 'ko', maps: 'naver', currency: 'KRW', fx: { KRW_CNY: 0.005 },
});
const frontmatter = '---\nid: day-1\ntab: D1\n---\n';
const render = (body: string) => compileMarkdown(frontmatter + body, trip);
const card = (type: string, id: string, args = '', body = '') => `::: ${type} {#${id} ${args}}\n${body}\n:::\n\n`;

describe('Markdown 编译', () => {
  it('保留空模板锚点，不显示空徽章、占位清单或占位短语', () => {
    const empty = [
      card('summary', 'd1-summary', '', '<!-- 未填写 -->'),
      card('spot', 'd1-spot', 'time="" place="" local="" price=""'),
      card('transit', 'd1-bus', 'mode=bus route="" from="" to=""'),
      card('checklist', 'd1-checks', '', '- [ ] <!-- 未填写 -->'),
      card('phrases', 'd1-phrases', '', '| 中文 | 当地语 | 发音 |\n|---|---|---|\n| 你好 | | |'),
    ].join('');
    const data = render(empty + card('notes', 'd1-notes', 'lines=8'));
    const html = serialize(data.fragment);
    expect(data.blockIds).toHaveLength(6);
    expect(html.match(/class="empty-anchor"/g)).toHaveLength(5);
    expect(html).not.toMatch(/未填写|你好|<input|公交/);
    expect(html).toContain('--note-lines:8');
  });

  it('渲染行内属性、地图、司机卡片、可折叠卡片和五种交通', () => {
    const modes = ['bus', 'taxi', 'walk', 'ferry', 'flight'];
    const body = '## 标题 {#d1-heading}\n[重点]{.c-blue}\n\n' +
      modes.map(mode => card('transit', `d1-${mode}`, `mode=${mode} route=201 dur="40 分"`)).join('') +
      card('spot', 'd1-spot', 'place="测试地点" local="제주" addr="제주 도로" time="09:00"') +
      card('food', 'd1-food', 'place=午餐 local="식당" price="1000"') +
      card('stay', 'd1-stay', 'local="숙소" checkin=15:00 checkout=10:00') +
      card('card', 'd1-more', 'collapsed title="详情"', '补充文字');
    const data = render(body);
    const html = serialize(data.fragment);
    expect(data.issues).toEqual([]);
    expect(html).toContain('<span class="c-blue">重点</span>');
    expect(html).toContain('<details id="d1-more"');
    expect(html).toContain('lang="ko"');
    expect(html).toContain('nmap://search?');
    expect(html).toContain('data-address="제주 도로"');
    expect(html).toContain('入住 15:00');
    for (const mode of modes) expect(html).toContain(`transit-${mode}`);
  });

  it('预算按日期筛选，汇总两种货币并验证其余展示组件', () => {
    const markdown = frontmatter +
      card('summary', 'd1-summary', 'route="测试甲 → 测试乙"') +
      card('budget', 'd1-budget', 'day=day-1') +
      card('checklist', 'd1-list', '', '- [ ] 带雨伞 <!-- check:umbrella -->\n- [x] 另一项 <!-- check:another -->') +
      card('phrases', 'd1-phrases', '', '| 中文 | 当地语 | 发音 |\n|---|---|---|\n| 您好 | 안녕하세요 | an-nyeong |') +
      card('gallery', 'd1-gallery', '', '![测试](../images/sample.jpg)') +
      card('columns', 'd1-columns', '', '段落一\n\n段落二') +
      ['note', 'tip', 'warn'].map(type => card(type, `d1-${type}`, '', '内容')).join('');
    const data = compileMarkdown(markdown, trip, {
      currency: 'KRW',
      items: [
        { id: 'a', label: '车费', amount: 10_000, cat: 'transport', day: 'day-1' },
        { id: 'b', label: '其他日程', amount: 20, currency: 'CNY', cat: 'food', day: 'day-2' },
      ],
    });
    const html = serialize(data.fragment);
    expect(data.issues).toEqual([]);
    expect(html).toMatch(/10,000/);
    expect(html).toMatch(/50\.00/);
    expect(html).not.toContain('其他日程');
    expect(html).toContain('data-phrase="안녕하세요"');
    expect(html.match(/task-list-item-checkbox/g)).toHaveLength(2);
    expect(data.references.find(ref => ref.kind === 'image')?.value).toBe('../images/sample.jpg');
    for (const type of ['note', 'tip', 'warn', 'columns']) expect(html).toContain(`component ${type}`);
  });

  it('发出未知写法的警告，并报告无 ID 或重复 ID', () => {
    const data = render('## 缺少 ID\n\n## 重复 {#d1-reused}\n\n' +
      card('odd', 'd1-reused', 'unknown=1', '还可以阅读') + '## 属性 {#d1-attrs unfamiliar=1}');
    expect(data.issues.filter(issue => issue.level === 'warning').map(issue => issue.message)).toEqual([
      '未知容器：odd', '未知属性：odd.unknown', '未知属性：unfamiliar',
    ]);
    expect(data.issues.filter(issue => issue.level === 'error')).toHaveLength(2);
  });
});

it('清单事项的稳定 ID 独立于文字、同名项目和顺序', () => {
  const before = render('- [ ] 带伞 <!-- check:umbrella -->\n- [ ] 带伞 <!-- check:spare -->\n');
  const after = render('- [ ] 带伞 <!-- check:spare -->\n- [ ] 带折叠伞 <!-- check:umbrella -->\n');
  expect(before.checklistIds).toEqual(['umbrella', 'spare']);
  expect(after.checklistIds).toEqual(['spare', 'umbrella']);
  expect(serialize(after.fragment)).toMatch(/data-check-id="umbrella"[\s\S]*带折叠伞/);
  expect(after.blockIds).toEqual([]);
});
