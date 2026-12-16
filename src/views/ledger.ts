import type { CompiledTrip } from '../content/types';
import { categoryNames } from '../content/finance-options';
import { exchangeRate, minorMoney } from '../ledger/money';
import { currentRates, summarize } from '../ledger/summary';
import { expenseHome, me, memberColors, paymentNames, referencedMembers, type Ledger, type Member } from '../ledger/model';
import {
  ledgerEvents, newMemberId, recordSettlement, removeEntry, removeMember, saveMember, saveSettings,
} from '../store/ledger';
import { readLocalTrip } from '../store/local';
import { sameValue } from '../store/local-ledger';
import { tripRoute, ledgerRoute, type LedgerTab } from '../router';
import { anchor, element } from '../ui/dom';
import { action, choices, field, formError, memberName, status, toggle } from '../ui/ledger-fields';
import { showDialog } from '../ui/dialogs';
import { expenseDialog } from '../ui/quick-expense';
import { cny, dayLabel, dayToday, ledgerOverview, settlementReport } from './ledger-panels';

const tabs: Record<LedgerTab, string> = { overview: '概览', entries: '明细', split: 'AA 结算', settings: '设置' };

export function connectLedger(trip: CompiledTrip, main: HTMLElement, current: LedgerTab | undefined,
  signal: AbortSignal, writable: boolean, section?: string) {
  const { meta } = trip;
  const paper = element('section', 'paper ledger-paper');
  paper.id = 'current-section';
  paper.setAttribute('aria-labelledby', 'tab-ledger');
  paper.setAttribute('role', 'tabpanel');
  const quick = action('＋ 记一笔', () => { if (ledger) expenseDialog(trip, ledger, { day: current ? undefined : section }); }, 'ledger-quick action');
  quick.hidden = true;
  const feedback = status();
  let ledger: Ledger | undefined;
  let category = '';
  let payer = '';
  let sequence = 0;
  let busy = false;
  let notice = '';
  const rateDrafts = new Map<string, string>();
  if (current) {
    paper.append(element('p', '', '正在读取账本…'));
    main.replaceChildren(paper);
  }
  main.append(quick);

  async function refresh() {
    const attempt = ++sequence;
    try {
      const { ledger: data, migrationError } = await readLocalTrip(meta);
      if (signal.aborted || attempt !== sequence) return;
      const changed = !sameValue(ledger, data);
      ledger = data;
      if (changed) draw(data);
      if (current) feedback.textContent = migrationError ? formError(migrationError) + '。当前显示上次保存的账本。' : notice;
    } catch (error) {
      if (signal.aborted || attempt !== sequence || !current) return;
      feedback.textContent = formError(error);
      if (!ledger) paper.replaceChildren(element('h1', '', '账本'), feedback,
        action('重新读取账本', () => void refresh()));
    }
  }
  async function perform(task: () => Promise<unknown>, message = '') {
    if (busy) return;
    busy = true;
    feedback.textContent = '处理中…';
    try {
      const result = await task();
      notice = result === false ? '' : message;
      await refresh();
    } catch (error) {
      notice = formError(error);
      feedback.textContent = notice;
    } finally { busy = false; }
  }

  function draw(data: Ledger) {
    const day = trip.sections.find(item => item.meta.id === section)?.meta;
    const today = dayToday(meta);
    const during = meta.dates ? today >= meta.dates[0] && today <= meta.dates[1] : day?.date === today;
    quick.hidden = !writable || !(current || (section && /^day-\d+$/.test(section) && (during || data.settings.alwaysShow)));
    if (!current) return;
    const active = current === 'split' && !data.settings.split ? 'overview' : current;
    const nav = element('nav', 'ledger-nav');
    nav.setAttribute('aria-label', '账本页面');
    for (const [key, label] of Object.entries(tabs)) {
      if (key === 'split' && !data.settings.split) continue;
      const link = anchor(ledgerRoute(meta.id, key as LedgerTab), label);
      if (active === key) link.setAttribute('aria-current', 'page');
      nav.append(link);
    }
    paper.replaceChildren(element('h1', '', '账本'), nav);
    if (!writable) paper.append(element('p', 'ledger-muted', '从 iPad 或 iPhone 的主屏幕打开旅行指南，即可记账和修改本机数据。'));
    switch (active) {
      case 'overview': {
        paper.append(ledgerOverview(trip, data));
        const { prepaid } = summarize(meta, trip.budget, data);
        if (prepaid.length) {
          const group = element('div', 'ledger-prepaid');
          group.append(element('h3', '', '已计入实际支出的预付项目'));
          for (const item of prepaid) {
            const row = element('div', 'ledger-row');
            row.append(element('span', '', `${item.label} · ${dayLabel(trip, item.day)}`));
            if (writable && data.settings.split) row.append(action('将预付项记入账本', () => expenseDialog(trip, data, { prepaid: item })));
            group.append(row);
          }
          paper.append(group);
        }
        break;
      }
      case 'entries': paper.append(details(data)); break;
      case 'split': paper.append(settlement(data)); break;
      case 'settings': paper.append(settings(data)); break;
    }
    feedback.textContent = notice;
    paper.append(feedback);
  }

  function details(data: Ledger) {
    const content = element('div', 'ledger-details');
    const filters = element('div', 'ledger-filters');
    const categorySelect = choices([['', '全部'], ...Object.entries(categoryNames)], category);
    categorySelect.addEventListener('change', () => { category = categorySelect.value; draw(data); });
    filters.append(field('类别', categorySelect));
    if (data.settings.split) {
      const payers = choices([['', '全部'], ...data.members.map(member => [member.id, member.name] as const)], payer);
      payers.addEventListener('change', () => { payer = payers.value; draw(data); });
      filters.append(field('付款人', payers));
    }
    content.append(filters);
    const groups = new Map<string | undefined, Extract<Ledger['entries'][number], { type: 'expense' }>[]>();
    const names = new Map(data.members.map(member => [member.id, member.name]));
    for (const entry of [...data.entries].sort((a, b) => Date.parse(b.ts) - Date.parse(a.ts))) {
      if (entry.type !== 'expense' || (category && entry.cat !== category) || (data.settings.split && payer && entry.payer !== payer)) continue;
      const group = groups.get(entry.day) ?? [];
      group.push(entry);
      groups.set(entry.day, group);
    }
    if (!groups.size) content.append(element('p', 'ledger-muted', '当前没有符合条件的支出。'));
    const ordered = [...new Set([...trip.sections.map(section => section.meta.id), ...groups.keys()])];
    for (const day of ordered) {
      const entries = groups.get(day);
      if (!entries) continue;
      const list = element('section', 'ledger-day');
      list.append(element('h3', '', `${dayLabel(trip, day)} · ${cny(entries.reduce((total, entry) => total + expenseHome(entry), 0))}`));
      for (const entry of entries) {
        const row = element('div', 'ledger-entry');
        const label = element('div', 'ledger-entry-label');
        const amount = entry.currency === 'CNY' ? cny(entry.amount)
          : `${cny(expenseHome(entry))} · ${minorMoney(entry.amount, entry.currency, entry.hundredths)}`;
        const title = element('div', 'ledger-row');
        title.append(element('strong', '', entry.note || categoryNames[entry.cat]), element('span', 'ledger-amount', amount));
        const timestamp = new Intl.DateTimeFormat('zh-CN', {
          timeZone: meta.timezone, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
        }).format(new Date(entry.ts));
        const description = [timestamp, categoryNames[entry.cat], paymentNames[entry.method],
          data.settings.split ? `${names.get(entry.payer)}付款` : '', entry.budget ? '预付' : ''].filter(Boolean).join(' · ');
        label.append(title, element('small', '', description));
        if (entry.anchor && day && trip.sections.some(section => section.meta.id === day && section.blockIds.includes(entry.anchor!))) {
          label.append(anchor(tripRoute(meta.id, day, entry.anchor), '查看关联内容'));
        }
        row.append(label);
        if (writable) {
          const options = element('div', 'ledger-entry-actions');
          options.append(action('编辑', () => expenseDialog(trip, data, { original: entry })),
            action('删除', () => confirmAction('删除这笔支出？', () => removeEntry(meta, entry), '支出已删除')));
          const open = action('操作', () => showActions(!row.classList.contains('ledger-entry-revealed')), 'ledger-entry-open action');
          open.setAttribute('aria-expanded', 'false');
          function showActions(visible: boolean) {
            row.classList.toggle('ledger-entry-revealed', visible);
            open.setAttribute('aria-expanded', String(visible));
          }
          title.append(open);
          row.append(options);
          let start: [number, number] | undefined;
          row.addEventListener('touchstart', event => { start = [event.touches[0].clientX, event.touches[0].clientY]; }, { passive: true });
          row.addEventListener('touchend', event => {
            if (start && Math.abs(event.changedTouches[0].clientY - start[1]) < 40) {
              const delta = event.changedTouches[0].clientX - start[0];
              if (Math.abs(delta) > 45) showActions(delta < 0);
            }
            start = undefined;
          }, { passive: true });
        }
        list.append(row);
      }
      content.append(list);
    }
    return content;
  }

  function confirmAction(titleText: string, task: () => Promise<unknown>, message: string) {
    const panel = element('div', 'ledger-dialog-body');
    const title = element('h2', '', titleText);
    title.id = 'dialog-title';
    const confirm = action('确认', () => {
      dialog.close();
      void perform(task, message);
    }, 'action ledger-primary');
    panel.append(title, confirm);
    const dialog = showDialog(panel, 'ledger-dialog');
  }

  function settlement(data: Ledger) {
    const { content, rows, transfers, transferLabel, names } = settlementReport(data);
    content.prepend(element('h2', '', 'AA 结算'));
    const personal = rows.find(row => row.member.id === me)?.personal;
    if (personal) content.append(element('p', 'ledger-muted', `我的个人支出 ${cny(personal)}`));
    content.append(element('h3', '', '建议转账'));
    if (!transfers.length) content.append(element('p', 'ledger-muted', '当前已平账。'));
    for (const transfer of transfers) {
      const row = element('div', 'ledger-row');
      row.append(element('span', '', transferLabel(transfer)));
      if (writable) row.append(action('标记已结清', () => confirmAction(`确认已转账 ${transferLabel(transfer)}？`,
        () => recordSettlement(meta, transfer), '已记录结清')));
      content.append(row);
    }
    const description = [`${meta.name} · AA 结算`,
      ...rows.map(row => `${row.member.name}：已付 ${cny(row.paid)}，应摊 ${cny(row.share)}，差额 ${cny(row.balance)}`),
      ...(transfers.length ? transfers.map(transferLabel) : ['当前已平账。'])].join('\n');
    content.append(action('复制文字', () => {
      if (!navigator.clipboard?.writeText) { readableCopy(description); return; }
      void navigator.clipboard.writeText(description).then(() => { feedback.textContent = '已复制'; }, () => readableCopy(description));
    }));
    const history = data.entries.filter(entry => entry.type === 'settlement').sort((a, b) => Date.parse(b.ts) - Date.parse(a.ts));
    if (history.length) content.append(element('h3', '', '结清记录'));
    for (const entry of history) {
      const row = element('div', 'ledger-row');
      row.append(element('span', '', `${entry.ts.slice(0, 10)} · ${names.get(entry.from)} → ${names.get(entry.to)} · ${cny(entry.amount)}`));
      if (writable) row.append(action('撤销结清', () => confirmAction('撤销这笔结清？', () => removeEntry(meta, entry), '已撤销结清')));
      content.append(row);
    }
    return content;
  }

  function settings(data: Ledger) {
    const content = element('div', 'ledger-settings');
    const split = toggle('多人分账（AA）', data.settings.split);
    const always = toggle('始终在日程显示「记一笔」', !!data.settings.alwaysShow);
    split.input.disabled = always.input.disabled = !writable;
    for (const [setting, control] of [['split', split], ['alwaysShow', always]] as const) {
      control.input.addEventListener('change', () => {
        const checked = control.input.checked;
        control.input.checked = !!data.settings[setting];
        if (busy) return;
        control.input.disabled = true;
        void perform(() => saveSettings(meta, saved => {
          if (saved[setting] !== data.settings[setting] && saved[setting] !== checked) {
            throw new Error('此设置已在另一页面修改，请核对后重试');
          }
          return { ...saved, [setting]: checked };
        }), '设置已保存').finally(() => { control.input.disabled = !writable; });
      });
    }
    content.append(split.wrapper, always.wrapper);
    if (data.settings.split) {
      content.append(element('h3', '', '成员'));
      const used = referencedMembers(data.entries);
      for (const member of data.members) {
        const row = element('div', 'ledger-row');
        const label = memberName(member.name, member.color);
        label.append(member.me ? '（我）' : member.archived ? '（已归档）' : '');
        row.append(label);
        if (writable) {
          if (member.id !== me) {
            row.append(action(member.archived ? '恢复' : '归档', () => void perform(
              () => saveMember(meta, { ...member, archived: !member.archived }, member), '成员已更新')));
            if (!used.has(member.id)) row.append(action('删除', () => confirmAction(`删除成员「${member.name}」？`,
              () => removeMember(meta, member), '成员已删除')));
          }
          row.append(action('编辑', () => editMember(member)));
        }
        content.append(row);
      }
      if (writable) content.append(action('添加成员', () => editMember()));
    }

    const sourceCurrencies = [...new Set([meta.currency, ...(trip.budget?.items ?? []).map(item => item.currency ?? trip.budget!.currency)])]
      .filter(code => code !== 'CNY');
    if (sourceCurrencies.length) {
      content.append(element('h3', '', '汇率'), element('p', 'ledger-muted', '已记录的支出保留原汇率。新的汇率用于后续记录和预算换算。'));
      for (const source of sourceCurrencies) {
        const input = element('input');
        input.inputMode = 'decimal';
        input.disabled = !writable;
        const pair = `${source}_CNY`;
        const configured = exchangeRate(currentRates(meta, data), source, 'CNY', meta.homeCurrency);
        input.value = rateDrafts.get(pair) ?? (configured ? String(configured) : '');
        input.addEventListener('input', () => rateDrafts.set(pair, input.value));
        const row = element('div', 'ledger-filters');
        row.append(field(`1 ${source} 折合 CNY`, input));
        if (writable) row.append(action('保存汇率', () => void perform(async () => {
          const draft = input.value;
          const value = Number(draft.trim().replace(',', '.'));
          if (!Number.isFinite(value) || value <= 0) throw new Error('请输入大于零的有效汇率');
          await saveSettings(meta, saved => {
            if (saved.fx[pair] !== data.settings.fx[pair] && saved.fx[pair] !== value) {
              throw new Error('此汇率已在另一页面修改，请核对后重试');
            }
            return { ...saved, fx: { ...saved.fx, [pair]: value } };
          });
          if (rateDrafts.get(pair) === draft) rateDrafts.delete(pair);
        }, '汇率已保存')));
        content.append(row);
      }
    }
    return content;
  }

  function editMember(member?: Member) {
    const form = element('form', 'ledger-form');
    const title = element('h2', '', member ? '编辑成员' : '添加成员');
    title.id = 'dialog-title';
    const name = element('input');
    name.value = member?.name ?? '';
    name.required = true;
    name.maxLength = 40;
    const labels = ['橙色', '蓝绿色', '蓝色', '紫色', '红色', '绿色', '粉色', '灰蓝色'];
    const color = choices(memberColors.map((key, index) => [key, labels[index]]), member?.color ??
      memberColors[(ledger?.members.length ?? 0) % memberColors.length]);
    const save = element('button', 'action ledger-primary', '保存成员');
    const message = status();
    form.append(title, field('姓名', name), field('颜色', color), message, save);
    const dialog = showDialog(form, 'ledger-dialog');
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (!name.value.trim() || save.disabled) return;
      save.disabled = true;
      try {
        await saveMember(meta, { ...member, id: member?.id ?? newMemberId(), name: name.value.trim(),
          color: color.value as Member['color'] }, member);
        dialog.close();
      } catch (error) { message.textContent = formError(error); }
      finally { save.disabled = false; }
    });
  }

  ledgerEvents.addEventListener('change', event => {
    if (event instanceof CustomEvent && event.detail === meta.id && !busy) void refresh();
  }, { signal });
  window.addEventListener('focus', () => { if (!busy) void refresh(); }, { signal });
  void refresh();
}

function readableCopy(text: string) {
  const panel = element('div', 'ledger-dialog-body');
  const title = element('h2', '', '复制结算文字');
  title.id = 'dialog-title';
  const area = element('textarea');
  area.value = text;
  area.readOnly = true;
  area.rows = 8;
  panel.append(title, area);
  showDialog(panel, 'ledger-dialog');
  area.select();
}
