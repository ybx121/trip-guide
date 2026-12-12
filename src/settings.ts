import type { CompiledTrip } from './content/types';
import type { Font } from './content/schema';
import { offlineSettings } from './ui/offline';

export const fontLabels = { sans: '系统黑体', song: '思源宋体', kai: '霞鹜文楷' } as const;
type Heading = Font | 'body';
type Preferences = { body?: Font; heading?: Heading };
const pencilKey = 'trip-guide/pencil-always';
const inkEnabledKey = 'trip-guide/ink-enabled';
const settingsKey = 'trip-guide/fonts';

export function getPreference(key: string) {
  try { return localStorage.getItem(key); } catch { return null; }
}

export function savePreference(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* Storage can be unavailable in private mode. */ }
}

const isFont = (value: unknown): value is Font => typeof value === 'string' && Object.hasOwn(fontLabels, value);
let preferences: Preferences = {};
try {
  const value = JSON.parse(getPreference(settingsKey) ?? '{}');
  preferences = {
    body: isFont(value.body) ? value.body : undefined,
    heading: value.heading === 'body' || isFont(value.heading) ? value.heading : undefined,
  };
} catch { /* Use trip defaults if stored preferences cannot be read. */ }

export function applyFonts(trip?: CompiledTrip, standard = false) {
  const body = (standard ? undefined : preferences.body) ?? trip?.meta.fonts.body ?? 'sans';
  const heading = (standard ? undefined : preferences.heading) ?? trip?.meta.fonts.heading ?? 'kai';
  document.documentElement.dataset.fontBody = body;
  document.documentElement.dataset.fontHeading = heading;
}

let inkEnabled = getPreference(inkEnabledKey) === '1';

export const applePencilEnabled = () => inkEnabled;
export const pencilAlways = () => inkEnabled && getPreference(pencilKey) === '1';

export function setReadingBodyFont(body: Font, trip: CompiledTrip) {
  preferences.body = body;
  savePreference(settingsKey, JSON.stringify(preferences));
  applyFonts(trip);
}

function selectFont(name: keyof Preferences, label: string) {
  const field = document.createElement('label');
  const caption = document.createElement('span');
  caption.textContent = label;
  caption.id = 'font-label-' + name;
  const select = document.createElement('select');
  select.setAttribute('aria-labelledby', caption.id);
  const options = { '': '使用旅行默认', ...(name === 'heading' ? { body: '跟随正文' } : {}), ...fontLabels };
  for (const [value, text] of Object.entries(options)) select.add(new Option(text, value));
  select.value = preferences[name] ?? '';
  field.append(caption, select);
  return { field, select };
}

export function settingsPanel(trip?: CompiledTrip) {
  const { field: body, select: bodySelect } = selectFont('body', '正文');
  const { field: heading, select: headingSelect } = selectFont('heading', '标题');
  const panel = document.createElement('div');
  panel.className = 'font-picker';
  panel.innerHTML = '<h2 id="dialog-title">设置</h2><h3>阅读字体</h3>';
  const sample = document.createElement('div');
  sample.className = 'font-sample';
  sample.innerHTML = '<h3>旅行指南</h3><p>从行前准备到旅途笔记。</p>';
  const refresh = () => {
    preferences = { body: (bodySelect.value || undefined) as Font | undefined, heading: (headingSelect.value || undefined) as Heading | undefined };
    savePreference(settingsKey, JSON.stringify(preferences));
    applyFonts(trip);
  };
  bodySelect.addEventListener('change', refresh);
  headingSelect.addEventListener('change', refresh);

  const inkSettings = document.createElement('div');
  inkSettings.className = 'ink-preferences';
  const feature = document.createElement('label');
  feature.className = 'ink-feature';
  const toggle = document.createElement('input');
  toggle.type = 'checkbox';
  toggle.setAttribute('role', 'switch');
  toggle.checked = inkEnabled;
  feature.append('Apple Pencil 手写', toggle);
  const note = document.createElement('p');
  note.className = 'ink-preference-note';
  note.textContent = '关闭后仍会保留本机笔迹。';

  const preference = document.createElement('label');
  preference.className = 'ink-preference';
  preference.hidden = !inkEnabled;
  const always = document.createElement('input');
  always.type = 'checkbox';
  always.checked = getPreference(pencilKey) === '1';
  always.addEventListener('change', () => {
    savePreference(pencilKey, always.checked ? '1' : '0');
  });
  preference.append(always, 'Pencil 始终可写');
  toggle.addEventListener('change', () => {
    inkEnabled = toggle.checked;
    savePreference(inkEnabledKey, inkEnabled ? '1' : '0');
    preference.hidden = !inkEnabled;
  });
  inkSettings.append(feature, note, preference);
  panel.append(body, heading, sample, inkSettings, offlineSettings());
  return panel;
}
