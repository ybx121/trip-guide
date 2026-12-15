import { identityBuild, mockPreview, testSite } from './auth/runtime';
import type { CompiledTrip } from './content/types';
import type { Font } from './content/schema';
import { offlineSettings } from './ui/offline';

export const fontLabels = { sans: '系统黑体', song: '思源宋体', kai: '霞鹜文楷' } as const;
type Heading = Font | 'body';
type Preferences = { body?: Font; heading?: Heading };
const settingsKey = 'trip-guide/fonts';
const preferenceKey = (key: string) => testSite ? 'auth-test/' + key : mockPreview ? 'auth-mock/' + key : key;

export function getPreference(key: string) {
  try { return localStorage.getItem(preferenceKey(key)); } catch { return null; }
}

export function savePreference(key: string, value: string) {
  try { localStorage.setItem(preferenceKey(key), value); } catch { /* Storage can be unavailable in private mode. */ }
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

// Kept for the inactive controller. Stored preferences can no longer enable writing.
export const pencilAlways = () => false;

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

export function settingsPanel(signal: AbortSignal) {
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
    applyFonts();
  };
  bodySelect.addEventListener('change', refresh);
  headingSelect.addEventListener('change', refresh);

  const identity = document.createElement('section');
  const identityTitle = document.createElement('h3');
  identityTitle.textContent = '个人同步';
  const identityNote = document.createElement('p');
  identityNote.className = 'ledger-muted';
  identityNote.textContent = testSite ? '测试环境 · 仅用合成资料。登录和内容同步尚未开放。' : '个人同步尚未开放。';
  identity.append(identityTitle, identityNote);
  panel.append(body, heading, sample, identity, offlineSettings(signal));
  if (identityBuild) {
    void import('./ui/personal-sync').then(({ personalSyncSettings }) => {
      if (identity.isConnected) identity.replaceWith(personalSyncSettings());
    });
  }
  return panel;
}
