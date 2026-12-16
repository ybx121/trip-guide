import type { Budget } from '../content/schema';
import type { CompiledTrip } from '../content/types';
import { categories, categoryNames } from '../content/finance-options';
import { expenseHome, me, paymentNames, type Expense, type Ledger } from '../ledger/model';
import { exchangeRate, expenseAmount, expenseDigits, majorAmount, minorDigits, minorMoney } from '../ledger/money';
import { currentRates } from '../ledger/summary';
import { newExpenseId, saveExpense } from '../store/ledger';
import { getPreference, savePreference } from '../settings';
import { showDialog } from './dialogs';
import { element } from './dom';
import { action, choices, field, formError, memberName, status, toggle } from './ledger-fields';

export function expenseDialog(trip: CompiledTrip, ledger: Ledger, options: {
  day?: string; original?: Expense; prepaid?: Budget['items'][number];
} = {}) {
  const { original, prepaid } = options;
  const { meta } = trip;
  let currency = original?.currency ?? (prepaid ? prepaid.currency ?? trip.budget!.currency : meta.currency);
  const currencies = [...new Set([meta.currency, 'CNY', currency])];
  const initial = original ?? (prepaid ? expenseAmount(prepaid.amount, currency) : undefined);
  const initialAmount = initial ? majorAmount(initial.amount, currency, initial.hundredths) : '';
  const amounts: Record<string, string> = { [currency]: initialAmount };
  const rates: Record<string, string> = original ? { [currency]: String(original.fx) } : {};
  const categoryKey = `trip-guide/ledger/${meta.id}/category`;
  const methodKey = `trip-guide/ledger/${meta.id}/method`;
  const items = <T extends string>(values: Record<T, string>) => Object.entries(values) as [T, string][];
  const form = element('form', 'ledger-form expense-form');
  const title = element('h2', '', original ? '编辑支出' : prepaid ? '将预付项记入账本' : '记一笔');
  title.id = 'dialog-title';
  const total = element('output', 'expense-amount');
  total.setAttribute('aria-label', '金额');
  const equivalent = element('p', 'expense-equivalent');
  const inputCurrency = choices(currencies.map(code => [code, code]), currency);
  const top = element('div', 'expense-top');
  top.append(total, field('币种', inputCurrency), equivalent);
  const keypad = element('div', 'expense-keypad');
  keypad.setAttribute('aria-label', '金额键盘');
  const attributes = element('div', 'expense-attributes');
  const category = makeChips('类别', items(categoryNames), original?.cat ?? prepaid?.cat ?? getPreference(categoryKey) ?? 'food');
  const method = makeChips('付款方式', items(paymentNames), original?.method ?? getPreference(methodKey) ?? 'card');
  const note = element('input');
  note.type = 'text';
  note.maxLength = 500;
  note.value = original?.note ?? prepaid?.label ?? '';
  const dayOptions = trip.sections.map(({ meta }) => [meta.id, meta.tab] as const);
  const initialDay = original?.day ?? prepaid?.day ?? options.day ?? '';
  const day = choices([['', '不关联日程'], ...dayOptions, ...(initialDay && !dayOptions.some(([id]) => id === initialDay)
    ? [[initialDay, initialDay] as const] : [])], initialDay);
  const block = choices([]);
  const refreshBlocks = (initial = '') => {
    const section = trip.sections.find(value => value.meta.id === day.value);
    const html = document.createElement('template');
    html.innerHTML = section?.html ?? '';
    const labels = new Map([...html.content.querySelectorAll<HTMLElement>('[data-block][id]')].map(node =>
      [node.id, (node.querySelector('summary, h2, h3')?.textContent ?? node.textContent ?? '').trim().slice(0, 38)]));
    block.replaceChildren(new Option('整页', ''));
    for (const id of section?.blockIds ?? []) block.add(new Option(labels.get(id) || id, id));
    if (initial && ![...block.options].some(option => option.value === initial)) block.add(new Option(initial, initial));
    block.value = initial;
    block.disabled = !day.value;
  };
  refreshBlocks(original?.anchor);
  day.addEventListener('change', () => refreshBlocks());

  const rate = element('input');
  rate.inputMode = 'decimal';
  const rateField = field('每 1 单位外币折合 CNY', rate);
  const updateRate = () => {
    const suggested = exchangeRate(currentRates(meta, ledger), currency, 'CNY', meta.homeCurrency);
    rate.value = rates[currency] ?? (suggested ? String(suggested) : '');
    rateField.hidden = currency === 'CNY';
  };
  attributes.append(category.group, method.group, field('备注', note), field('关联章节', day), field('关联内容块', block), rateField);

  const aa = element('fieldset', 'expense-aa');
  aa.append(element('legend', '', 'AA'));
  let payer = original?.payer ?? me;
  let participants = new Set(original?.participants ?? ledger.members.filter(member => !member.archived).map(member => member.id));
  const eligible = ledger.members.filter(member => !member.archived || member.id === payer || participants.has(member.id));
  const payerOptions = choices(eligible.map(member => [member.id, member.name]), payer);
  const participantsGroup = element('div', 'ledger-chips');
  const participantInputs = eligible.map(member => {
    const chip = toggle('', participants.has(member.id));
    chip.wrapper.classList.add('ledger-chip');
    chip.wrapper.append(memberName(member.name, member.color));
    chip.input.addEventListener('change', () => {
      if (chip.input.checked) participants.add(member.id); else participants.delete(member.id);
      refreshAmount();
    });
    participantsGroup.append(chip.wrapper);
    return { ...chip, member };
  });
  const choose = (ids: string[]) => {
    participants = new Set(ids);
    participantInputs.forEach(chip => { chip.input.checked = participants.has(chip.member.id); });
    refreshAmount();
  };
  payerOptions.addEventListener('change', () => { payer = payerOptions.value; refreshAmount(); });
  const share = element('p', 'expense-equivalent');
  aa.append(field('谁付的', payerOptions), element('p', 'expense-participant-label', '谁参与'), participantsGroup,
    action('全部', () => choose(eligible.filter(member => !member.archived).map(member => member.id))),
    action('仅自己', () => choose([payer])), share);

  const feedback = status();
  const save = element('button', 'action ledger-primary', '保存');
  save.type = 'submit';
  function readAmount() { return expenseAmount(amounts[currency] || '0', currency); }
  function readRate() { return currency === 'CNY' ? 1 : Number(rate.value.trim().replace(',', '.')); }

  function refreshAmount() {
    const raw = amounts[currency] ?? '';
    const value = readAmount();
    thousands.disabled = raw.includes('.');
    total.textContent = raw ? `${currency} ${Number(raw).toLocaleString('zh-CN', {
      minimumFractionDigits: raw.split('.')[1]?.length ?? 0, maximumFractionDigits: expenseDigits(currency),
    })}${raw.endsWith('.') ? '.' : ''}` : minorMoney(0, currency);
    let converted: number | undefined;
    try { converted = expenseHome({ ...value, currency, fx: readRate() }); } catch { /* The next entry requires an exchange rate. */ }
    equivalent.textContent = currency === 'CNY' ? '' : converted === undefined ? '请填写汇率' : `约 ${minorMoney(converted, 'CNY')}`;
    const count = participants.size;
    const remainder = count && converted !== undefined ? converted % count : 0;
    share.textContent = count && converted !== undefined
      ? `每人 ${minorMoney(Math.floor(converted / count), 'CNY')}${remainder ? ` · 尾差 ${minorMoney(remainder, 'CNY')} 计入付款人` : ''}` : '';
    save.disabled = (!value.amount && !value.hundredths) || converted === undefined || (ledger.settings.split && !count);
  }

  const addDigit = (key: string) => {
    const raw = amounts[currency] ?? '';
    if (key === '.' && (!expenseDigits(currency) || raw.includes('.'))) return;
    const next = key === '⌫' ? raw.slice(0, -1) : key === '.' ? (raw || '0') + '.'
      : (raw + key).replace(/^0+(?=\d)/, '');
    if (next.length > 13 || (next.split('.')[1]?.length ?? 0) > expenseDigits(currency)) return;
    amounts[currency] = next;
    refreshAmount();
  };
  const thousands = action('000', () => addDigit('000'), 'expense-key expense-thousands');
  const point = action('.', () => addDigit('.'), 'expense-key expense-point');
  point.title = '小数点';
  for (const key of ['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', '⌫']) {
    const button = key === '.' ? point : action(key, () => addDigit(key), 'expense-key');
    if (key === '⌫') button.setAttribute('aria-label', '退格');
    keypad.append(button);
  }
  keypad.append(thousands);
  const refreshKeypad = () => {
    point.hidden = !expenseDigits(currency);
    thousands.hidden = !!minorDigits(currency);
  };
  inputCurrency.addEventListener('change', () => {
    rates[currency] = rate.value;
    currency = inputCurrency.value;
    updateRate();
    refreshKeypad();
    refreshAmount();
  });
  rate.addEventListener('input', refreshAmount);
  form.addEventListener('keydown', event => {
    if (!(event.target instanceof HTMLElement) || event.target.closest('input, select') ||
      event.altKey || event.ctrlKey || event.metaKey) return;
    if (/^[0-9.]$/.test(event.key) || event.key === 'Backspace') {
      event.preventDefault();
      addDigit(event.key === 'Backspace' ? '⌫' : event.key);
    }
  });
  const grid = element('div', 'expense-grid');
  grid.append(keypad, attributes);
  form.append(title, top, grid);
  if (ledger.settings.split) form.append(aa);
  const footer = element('div', 'expense-save');
  footer.append(feedback, save);
  form.append(footer);
  refreshKeypad();
  updateRate();
  refreshAmount();
  const dialog = showDialog(form, 'ledger-dialog expense-sheet');
  const id = original?.id ?? (prepaid ? prepaidId(prepaid.id, ledger.deleted) : newExpenseId());
  let saving = false;
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (saving || save.disabled) return;
    saving = true;
    save.disabled = true;
    try {
      const ts = original?.ts ?? new Date().toISOString();
      await saveExpense(meta, {
        id, type: 'expense', ts, updatedAt: ts, ...readAmount(), currency, fx: readRate(),
        cat: category.value(), method: method.value(), note: note.value.trim() || undefined,
        day: day.value || undefined, anchor: block.value || undefined, budget: original?.budget ?? prepaid?.id,
        payer: ledger.settings.split ? payer : original?.payer ?? me,
        participants: ledger.settings.split ? [...participants] : original?.participants ?? [me],
      }, original);
      savePreference(categoryKey, category.value());
      savePreference(methodKey, method.value());
      dialog.close();
    } catch (error) { feedback.textContent = formError(error); }
    finally { saving = false; refreshAmount(); }
  });
}

function makeChips<T extends string>(label: string, items: [T, string][], initial: string) {
  let current = items.find(([value]) => value === initial)?.[0] ?? items[0][0];
  const group = element('fieldset', 'ledger-chips');
  group.append(element('legend', '', label));
  const buttons = items.map(([value, text]) => {
    const button = action(text, () => { current = value; refresh(); }, 'ledger-chip');
    group.append(button);
    return { value, button };
  });
  function refresh() { for (const item of buttons) item.button.setAttribute('aria-pressed', String(item.value === current)); }
  refresh();
  return { group, value: () => current };
}

function prepaidId(budget: string, deleted: string[]) {
  const base = 'e_prepaid_' + budget;
  if (!deleted.includes(base)) return base;
  const removed = new Set(deleted);
  let index = 2;
  while (removed.has(`${base}#${index}`)) index++;
  return `${base}#${index}`;
}
