import { element } from './dom';

export function action(label: string, run: () => void, className = 'action') {
  const button = element('button', className, label);
  button.type = 'button';
  button.addEventListener('click', run);
  return button;
}

export function field(label: string, control: HTMLElement) {
  const wrapper = element('label', 'ledger-field');
  wrapper.append(element('span', '', label), control);
  return wrapper;
}

export function choices(items: readonly (readonly [string, string])[], value = '') {
  const select = element('select');
  for (const [id, label] of items) select.add(new Option(label, id));
  select.value = value;
  return select;
}

export function toggle(label: string, checked: boolean) {
  const input = element('input');
  input.type = 'checkbox';
  input.checked = checked;
  const wrapper = element('label', 'ledger-toggle');
  wrapper.append(input, label);
  return { wrapper, input };
}

export function status() {
  const note = element('p', 'ledger-feedback');
  note.setAttribute('role', 'status');
  return note;
}

export function formError(error: unknown) {
  if (error instanceof Error && !['ZodError', 'SyntaxError'].includes(error.name)) return error.message;
  return '无法读取这份记录，请检查文件格式后重试。';
}

export function memberName(name: string, color: string) {
  const badge = element('span', 'ledger-member', name);
  badge.style.setProperty('--member-color', `var(--member-${color}, var(--accent))`);
  return badge;
}
