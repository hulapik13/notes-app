// Точка входа приложения: экраны, ввод, склейка крипто/хранилища/синхронизации.

import * as crypt from './crypto.js';
import { kv, notes, liveNotes, newNote, wipeLocal } from './store.js';
import { PROVIDERS, makeProvider, openVault, openVaultOffline, syncAll, changePassphrase } from './sync.js';
import { renderMarkdown } from './markdown.js';
import { makeZip } from './zip.js';
import { qrSvg } from './qr.js';

// Номер сборки. Показывается в настройках, чтобы можно было глазами убедиться,
// какая версия сейчас запущена, а не гадать, доехало обновление или нет.
const BUILD = 9;

const $ = (sel) => document.querySelector(sel);
const el = {};
['screen-lock','screen-list','screen-editor','screen-settings','provider-select','provider-fields','provider-howto',
 'storage-state','storage-msg','btn-test','btn-scan-key','step-pass','pass1','pass2','pass2-field',
 'pass-strength','pass-warning','pass-intro','btn-unlock','pass-msg','search','btn-sync','btn-settings',
 'sync-bar','note-list','btn-new','btn-back','btn-preview','btn-delete','note-title','note-body',
 'note-preview','editor-state','toolbar','btn-settings-back','btn-show-key','key-box','key-text','qr-box',
 'btn-copy-key','import-files','import-msg','btn-export-zip','btn-export-json','settings-storage',
 'btn-change-pass','settings-msg','btn-wipe','lock-on-start','btn-lock','version',
 'key-modal','modal-close','scan-area','scan-video','btn-scan-camera','key-input','btn-key-apply','key-msg','toast'].forEach((id) => { el[id] = document.getElementById(id); });

const state = {
  key: null,          // CryptoKey — только в памяти, при закрытии вкладки исчезает
  provider: null,
  settings: null,     // { provider, config }
  vaultExists: null,  // известно после проверки подключения
  current: null,      // редактируемая заметка
  list: [],
  query: '',
  syncing: false,
  saveTimer: null,
};

// ——— мелкие помощники ———

function show(screen) {
  document.querySelectorAll('.screen').forEach((s) => s.classList.remove('active'));
  el[screen].classList.add('active');
}

let toastTimer;
function toast(text, isError = false) {
  el.toast.textContent = text;
  el.toast.className = `toast${isError ? ' error' : ''}`;
  el.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.toast.hidden = true; }, isError ? 6000 : 3000);
}

function msg(node, text, kind = '') {
  node.textContent = text;
  node.className = `msg ${kind}`;
}

function fmtDate(ts) {
  const d = new Date(ts);
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  return sameDay
    ? d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString('ru-RU', { day: '2-digit', month: 'short', year: '2-digit' });
}

function titleOf(n) {
  return n.title?.trim() || n.body?.trim().split('\n')[0]?.slice(0, 60) || 'Без названия';
}

// ——— экран 1: хранилище ———

function renderProviderForm() {
  const Cls = PROVIDERS[el['provider-select'].value];
  const cfg = state.settings?.provider === Cls.id ? state.settings.config : {};
  el['provider-fields'].innerHTML = '';
  for (const f of Cls.fields) {
    const label = document.createElement('label');
    label.className = 'field';
    const span = document.createElement('span');
    span.textContent = f.label + (f.required ? '' : ' (необязательно)');
    const input = document.createElement('input');
    input.type = f.type || 'text';
    input.id = `cfg-${f.key}`;
    input.placeholder = f.placeholder || '';
    input.value = cfg[f.key] || '';
    input.autocomplete = 'off';
    input.spellcheck = false;
    label.append(span, input);
    if (f.hint) {
      const hint = document.createElement('span');
      hint.className = 'muted';
      hint.style.fontSize = '13px';
      hint.textContent = f.hint;
      label.append(hint);
    }
    el['provider-fields'].append(label);
  }
  renderHowto(Cls);
}

// Инструкцию «где взять доступ» даёт сам провайдер — форма её только показывает.
function renderHowto(Cls) {
  const box = el['provider-howto'];
  box.innerHTML = '';
  if (!Cls.howto) return;
  const details = document.createElement('details');
  details.className = 'howto';
  const summary = document.createElement('summary');
  summary.textContent = Cls.howto.summary;
  const ol = document.createElement('ol');
  for (const step of Cls.howto.steps) {
    const li = document.createElement('li');
    li.textContent = step;
    ol.append(li);
  }
  details.append(summary, ol);
  if (Cls.howto.note) {
    const p = document.createElement('p');
    p.className = 'muted';
    p.textContent = Cls.howto.note;
    details.append(p);
  }
  box.append(details);
}

function collectConfig() {
  const Cls = PROVIDERS[el['provider-select'].value];
  const config = {};
  for (const f of Cls.fields) {
    const v = document.getElementById(`cfg-${f.key}`).value.trim();
    if (f.required && !v) throw new Error(`Заполни поле «${f.label}»`);
    if (v) config[f.key] = v;
  }
  return { provider: Cls.id, config };
}

async function testStorage() {
  el['btn-test'].disabled = true;
  msg(el['storage-msg'], 'Проверяю…');
  try {
    const settings = collectConfig();
    const provider = makeProvider(settings);
    const info = await provider.testConnection();

    // Заодно выясняем, новое это хранилище или существующее — от этого зависит,
    // просить ли подтверждение парольной фразы.
    const vault = await provider.getFile('cryptonotes/vault.json');
    state.vaultExists = !!vault;
    state.settings = settings;
    state.provider = provider;
    await kv.set('settings', settings);

    el['storage-state'].textContent = 'подключено';
    el['storage-state'].className = 'pill pill-ok';
    msg(el['storage-msg'], info, 'ok');
    unlockStepTwo();
  } catch (e) {
    msg(el['storage-msg'], e.message, 'error');
  } finally {
    el['btn-test'].disabled = false;
  }
}

function unlockStepTwo() {
  el['step-pass'].classList.remove('disabled');
  const creating = !state.vaultExists;
  el['pass2-field'].hidden = !creating;
  el['pass-warning'].hidden = !creating;
  el['pass-intro'].textContent = creating
    ? 'Хранилище пустое — придумай парольную фразу. Из неё выводится ключ шифрования; она никуда не передаётся.'
    : 'Хранилище найдено. Введи парольную фразу, которой оно зашифровано.';
  el['btn-unlock'].textContent = creating ? 'Создать хранилище' : 'Открыть хранилище';
  el.pass1.autocomplete = creating ? 'new-password' : 'current-password';
  el.pass1.focus();
}

async function doUnlock() {
  const p1 = el.pass1.value;
  const creating = !state.vaultExists;
  if (!p1) return msg(el['pass-msg'], 'Введи парольную фразу', 'error');
  if (creating) {
    const rate = crypt.ratePassphrase(p1);
    if (rate.level === 'weak') return msg(el['pass-msg'], rate.text, 'error');
    if (p1 !== el.pass2.value) return msg(el['pass-msg'], 'Фразы не совпадают', 'error');
  }

  el['btn-unlock'].disabled = true;
  msg(el['pass-msg'], 'Вывожу ключ… это занимает пару секунд');
  try {
    // Даём браузеру перерисовать экран перед тяжёлым PBKDF2.
    await new Promise((r) => setTimeout(r, 30));
    const { key } = await openVault(state.provider, p1);
    state.key = key;
    await rememberKey(key);
    el.pass1.value = el.pass2.value = '';
    msg(el['pass-msg'], '');
    show('screen-list');
    await refreshList();
    doSync();
  } catch (e) {
    msg(el['pass-msg'], e.message, 'error');
  } finally {
    el['btn-unlock'].disabled = false;
  }
}

// Ключ шифрования можно сохранить на устройстве: IndexedDB хранит объект CryptoKey
// целиком, не раскрывая его байты даже коду приложения.
//
// Это не ослабляет защиту: сами заметки уже лежат здесь расшифрованными, иначе не
// работали бы поиск и офлайн. Требовать фразу при каждом запуске значило бы мешать
// хозяину телефона, ничего не отнимая у того, кто до телефона уже добрался.
// Кому нужна строгость — выключатель в настройках.
async function rememberKey(key) {
  if (await kv.get('lockOnStart')) return;
  try {
    await kv.set('cryptoKey', key);
  } catch {
    // Некоторые браузеры отказываются класть CryptoKey в хранилище — не беда,
    // просто фразу придётся вводить как раньше.
  }
}

async function forgetKey() {
  await kv.del('cryptoKey');
}

// ——— экран 2: список ———

async function refreshList() {
  state.list = await liveNotes();
  const q = state.query.trim().toLowerCase();
  const items = q
    ? state.list.filter((n) => `${n.title}\n${n.body}`.toLowerCase().includes(q))
    : state.list;

  el['note-list'].innerHTML = '';
  if (!items.length) {
    const div = document.createElement('div');
    div.className = 'empty';
    div.textContent = q
      ? 'Ничего не найдено'
      : 'Пока пусто. Нажми «+», чтобы создать заметку, или загрузи файлы в настройках.';
    el['note-list'].append(div);
    return;
  }

  const frag = document.createDocumentFragment();
  for (const n of items) {
    const card = document.createElement('article');
    card.className = 'note-card';
    card.tabIndex = 0;

    const h = document.createElement('h3');
    h.textContent = titleOf(n);

    const p = document.createElement('p');
    p.textContent = n.body.replace(/\s+/g, ' ').slice(0, 160);

    const meta = document.createElement('div');
    meta.className = 'note-meta';
    const time = document.createElement('span');
    time.textContent = fmtDate(n.updated);
    meta.append(time);
    if (n.dirty) {
      const dot = document.createElement('span');
      dot.className = 'dot-dirty';
      dot.title = 'Не отправлено в облако';
      meta.append(dot);
    }

    card.append(h, p, meta);
    card.addEventListener('click', () => openEditor(n));
    frag.append(card);
  }
  el['note-list'].append(frag);
}

function setSyncBar(text, isError = false) {
  el['sync-bar'].hidden = !text;
  el['sync-bar'].textContent = text || '';
  el['sync-bar'].className = `sync-bar${isError ? ' error' : ''}`;
}

async function doSync(silent = false) {
  if (!state.key || !state.provider || state.syncing) return;
  if (!navigator.onLine) {
    if (!silent) setSyncBar('Нет сети — изменения отправятся позже');
    return;
  }
  state.syncing = true;
  el['btn-sync'].classList.add('spinning');
  setSyncBar('Синхронизация…');
  try {
    const stats = await syncAll(state.provider, state.key, (m) => setSyncBar(m));
    await refreshList();
    const bits = [];
    if (stats.pulled) bits.push(`загружено ${stats.pulled}`);
    if (stats.pushed) bits.push(`отправлено ${stats.pushed}`);
    if (stats.deleted) bits.push(`удалено ${stats.deleted}`);
    if (stats.conflicts) bits.push(`конфликтов ${stats.conflicts}`);
    setSyncBar(bits.length ? `Готово: ${bits.join(', ')}` : 'Всё синхронизировано');
    if (stats.conflicts) {
      toast(`Обнаружено конфликтов: ${stats.conflicts}. Обе версии сохранены — ищи пометку «конфликт»`, true);
    }
    setTimeout(() => { if (!state.syncing) setSyncBar(''); }, 4000);
  } catch (e) {
    setSyncBar(`Синхронизация не удалась: ${e.message}`, true);
  } finally {
    state.syncing = false;
    el['btn-sync'].classList.remove('spinning');
  }
}

// ——— экран 3: редактор ———

function openEditor(note) {
  state.current = { ...note };
  el['note-title'].value = note.title;
  el['note-body'].value = note.body;
  el['note-preview'].hidden = true;
  el['note-body'].hidden = false;
  el.toolbar.hidden = false;
  el['editor-state'].textContent = `изменено ${fmtDate(note.updated)}`;
  el['editor-state'].classList.remove('saved');
  show('screen-editor');
  if (!note.title && !note.body) el['note-title'].focus();
}

function scheduleSave() {
  clearTimeout(state.saveTimer);
  el['editor-state'].textContent = 'изменяется…';
  el['editor-state'].classList.remove('saved');
  state.saveTimer = setTimeout(saveCurrent, 500);
}

async function saveCurrent() {
  if (!state.current) return;
  const title = el['note-title'].value;
  const body = el['note-body'].value;
  if (title === state.current.title && body === state.current.body) return;
  state.current = { ...state.current, title, body, updated: Date.now(), dirty: true };
  await notes.put(state.current);
  el['editor-state'].textContent = '✓ сохранено';
  el['editor-state'].classList.add('saved');
}

async function closeEditor() {
  clearTimeout(state.saveTimer);
  await saveCurrent();
  // Пустую только что созданную заметку не храним.
  if (state.current && !state.current.title.trim() && !state.current.body.trim() && !state.current.remoteSha) {
    await notes.purge(state.current.id);
  }
  state.current = null;
  show('screen-list');
  await refreshList();
  doSync(true);
}

async function deleteCurrent() {
  if (!state.current) return;
  if (!confirm('Удалить заметку? Она исчезнет и на других устройствах.')) return;
  clearTimeout(state.saveTimer);
  const n = state.current;
  if (!n.remoteSha) {
    await notes.purge(n.id); // в облако не попадала — стираем сразу
  } else {
    await notes.put({ ...n, deleted: true, deletedAt: Date.now(), dirty: true, updated: Date.now() });
  }
  state.current = null;
  show('screen-list');
  await refreshList();
  doSync(true);
}

// Панель форматирования. Обёртки вокруг выделения, префиксы — построчно;
// после вставки курсор возвращается туда, где его ждёт рука.
const MD_ACTIONS = {
  b: { wrap: '**' },
  i: { wrap: '*' },
  code: { wrap: '`' },
  h: { prefix: '## ' },
  list: { prefix: '- ' },
  task: { prefix: '- [ ] ' },
  quote: { prefix: '> ' },
  link: { link: true },
};

function applyMarkdown(kind) {
  const ta = el['note-body'];
  const action = MD_ACTIONS[kind];
  if (!action) return;

  const { selectionStart: from, selectionEnd: to, value } = ta;
  const selected = value.slice(from, to);

  if (action.wrap) {
    const w = action.wrap;
    // Повторное нажатие на уже обёрнутом тексте снимает разметку.
    const already = value.slice(from - w.length, from) === w && value.slice(to, to + w.length) === w;
    if (already) {
      ta.setRangeText(selected, from - w.length, to + w.length, 'select');
    } else {
      ta.setRangeText(w + selected + w, from, to, 'end');
      if (!selected) ta.setSelectionRange(from + w.length, from + w.length);
    }
  } else if (action.link) {
    const text = selected || 'текст';
    ta.setRangeText(`[${text}](https://)`, from, to, 'end');
    // Ставим курсор внутрь адреса — обычно дописывают именно его.
    const pos = from + text.length + 3 + 8;
    ta.setSelectionRange(pos, pos + 1);
  } else {
    // Префикс применяется к каждой строке выделения целиком.
    const lineStart = value.lastIndexOf('\n', from - 1) + 1;
    const lineEnd = value.indexOf('\n', to) === -1 ? value.length : value.indexOf('\n', to);
    const block = value.slice(lineStart, lineEnd);
    const p = action.prefix;
    const stripped = block
      .split('\n')
      .map((l) => (l.startsWith(p) ? l.slice(p.length) : p + l))
      .join('\n');
    ta.setRangeText(stripped, lineStart, lineEnd, 'end');
  }

  ta.focus();
  scheduleSave();
}

function togglePreview() {
  const showing = el['note-preview'].hidden;
  if (showing) {
    el['note-preview'].innerHTML = renderMarkdown(el['note-body'].value);
    el['note-preview'].hidden = false;
    el['note-body'].hidden = true;
    el.toolbar.hidden = true;
  } else {
    el['note-preview'].hidden = true;
    el['note-body'].hidden = false;
    el.toolbar.hidden = false;
  }
}

// ——— экран 4: настройки ———

function accessKey() {
  const payload = { v: 1, p: state.settings.provider, c: state.settings.config };
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  return 'cnk1:' + crypt.toB64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function parseAccessKey(str) {
  const s = str.trim();
  if (!s.startsWith('cnk1:')) throw new Error('Это не ключ доступа — строка должна начинаться с cnk1:');
  const b64 = s.slice(5).replace(/-/g, '+').replace(/_/g, '/');
  const json = new TextDecoder().decode(crypt.fromB64(b64 + '=='.slice(0, (4 - (b64.length % 4)) % 4)));
  const obj = JSON.parse(json);
  if (!PROVIDERS[obj.p]) throw new Error('Неизвестный тип хранилища в ключе');
  return { provider: obj.p, config: obj.c };
}

async function renderSettings() {
  el.version.textContent = `cryptonotes · сборка ${BUILD} · AES-256-GCM · PBKDF2-SHA256`;
  el['lock-on-start'].checked = !!(await kv.get('lockOnStart'));
  const lastSync = await kv.get('lastSync');
  const all = await notes.all();
  const dirty = all.filter((n) => n.dirty).length;
  // Состав полей у каждого провайдера свой, поэтому список строим по его описанию,
  // пропуская секреты.
  const Cls = PROVIDERS[state.settings.provider];
  const lines = [['Хранилище', Cls.label]];
  for (const f of Cls.fields) {
    if (f.type === 'password') continue;
    const v = state.settings.config[f.key];
    if (v) lines.push([f.label, v]);
  }
  lines.push(
    ['Заметок', String(all.filter((n) => !n.deleted).length)],
    ['Не отправлено', String(dirty)],
    ['Последняя синхронизация', lastSync ? new Date(lastSync).toLocaleString('ru-RU') : '—']
  );
  el['settings-storage'].innerHTML = '';
  for (const [k, v] of lines) {
    const row = document.createElement('div');
    row.className = 'kv-line';
    const a = document.createElement('span');
    a.textContent = k;
    const b = document.createElement('span');
    b.textContent = v;
    row.append(a, b);
    el['settings-storage'].append(row);
  }
}

async function importFiles(fileList) {
  const files = [...fileList];
  if (!files.length) return;
  msg(el['import-msg'], `Читаю ${files.length} файлов…`);
  const created = [];
  for (const f of files) {
    const text = await f.text();
    const name = f.name.replace(/\.(txt|md|markdown)$/i, '');
    created.push(newNote({ title: name, body: text, created: f.lastModified || Date.now(), updated: Date.now() }));
  }
  await notes.putMany(created);
  msg(el['import-msg'], `Добавлено заметок: ${created.length}. Отправляю в облако…`, 'ok');
  await refreshList();
  await doSync();
  msg(el['import-msg'], `Готово. Добавлено заметок: ${created.length}`, 'ok');
}

function download(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function safeName(s, id) {
  const base = (s || 'note').replace(/[\\/:*?"<>|\n\r]/g, '_').trim().slice(0, 60) || 'note';
  return `${base}-${id.slice(0, 6)}.md`;
}

async function exportZip() {
  const list = await liveNotes();
  if (!list.length) return toast('Нечего экспортировать');
  const files = list.map((n) => ({
    name: safeName(titleOf(n), n.id),
    content: `# ${titleOf(n)}\n\n${n.body}\n`,
    date: new Date(n.updated),
  }));
  const stamp = new Date().toISOString().slice(0, 10);
  download(makeZip(files), `notes-${stamp}.zip`);
  toast(`В архиве заметок: ${files.length}. Внутри — открытый текст, храни бережно`);
}

async function exportJson() {
  const list = await liveNotes();
  const data = {
    app: 'cryptonotes',
    exportedAt: new Date().toISOString(),
    warning: 'Содержимое НЕ зашифровано',
    notes: list.map(({ id, title, body, created, updated }) => ({ id, title, body, created, updated })),
  };
  download(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }), 'notes-backup.json');
  toast('Резервная копия сохранена в открытом виде');
}

async function doChangePassphrase() {
  const oldP = prompt('Текущая парольная фраза:');
  if (!oldP) return;
  try {
    await openVaultOffline(oldP);
  } catch (e) {
    return msg(el['settings-msg'], e.message, 'error');
  }
  const newP = prompt('Новая парольная фраза:');
  if (!newP) return;
  const rate = crypt.ratePassphrase(newP);
  if (rate.level === 'weak') return msg(el['settings-msg'], rate.text, 'error');
  if (prompt('Повтори новую фразу:') !== newP) {
    return msg(el['settings-msg'], 'Фразы не совпадают', 'error');
  }
  if (!confirm('Все заметки будут перешифрованы и заново отправлены в облако. Не закрывай приложение до конца операции. Продолжить?')) return;

  msg(el['settings-msg'], 'Перешифровываю…');
  try {
    const newKey = await changePassphrase(state.provider, state.key, newP, (m) => msg(el['settings-msg'], m));
    state.key = newKey;
    await rememberKey(newKey);
    msg(el['settings-msg'], 'Готово. На других устройствах понадобится новая фраза', 'ok');
    await renderSettings();
  } catch (e) {
    msg(el['settings-msg'], `Не удалось завершить: ${e.message}. Часть заметок могла остаться со старой фразой — повтори операцию`, 'error');
  }
}

// ——— ввод ключа доступа: камера или вставка вручную ———
//
// Штатная камера телефона распознаёт в QR только ссылки, а ключ начинается с cnk1:
// и ею игнорируется. Поэтому сканер нужен свой. BarcodeDetector есть в Chrome на
// Android; где его нет, остаётся ручная вставка — она работает всегда.

let scanStream = null;
let scanTimer = null;

function openKeyModal() {
  el['key-input'].value = '';
  msg(el['key-msg'], '');
  el['scan-area'].hidden = true;
  el['btn-scan-camera'].hidden = !('BarcodeDetector' in window) || !navigator.mediaDevices?.getUserMedia;
  el['key-modal'].hidden = false;
}

function closeKeyModal() {
  stopScan();
  el['key-modal'].hidden = true;
}

function stopScan() {
  clearInterval(scanTimer);
  scanTimer = null;
  if (scanStream) {
    scanStream.getTracks().forEach((t) => t.stop());
    scanStream = null;
  }
  el['scan-video'].srcObject = null;
  el['scan-area'].hidden = true;
}

async function startScan() {
  try {
    scanStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' } },
      audio: false,
    });
  } catch {
    return msg(el['key-msg'], 'Камера недоступна — разреши доступ в настройках браузера или вставь ключ вручную', 'error');
  }

  el['scan-area'].hidden = false;
  const video = el['scan-video'];
  video.srcObject = scanStream;
  await video.play().catch(() => {});

  const detector = new BarcodeDetector({ formats: ['qr_code'] });
  msg(el['key-msg'], 'Ищу QR-код…');

  scanTimer = setInterval(async () => {
    try {
      const codes = await detector.detect(video);
      const hit = codes.find((c) => c.rawValue?.startsWith('cnk1:'));
      if (!hit) return;
      stopScan();
      el['key-input'].value = hit.rawValue;
      applyKeyFromInput();
    } catch {
      /* кадр не разобрался — пробуем следующий */
    }
  }, 350);
}

function applyKeyFromInput() {
  try {
    const settings = parseAccessKey(el['key-input'].value);
    el['provider-select'].value = settings.provider;
    state.settings = settings;
    renderProviderForm();
    closeKeyModal();
    msg(el['storage-msg'], 'Ключ принят. Нажми «Проверить подключение»', 'ok');
    toast('Настройки заполнены из ключа');
  } catch (e) {
    msg(el['key-msg'], e.message, 'error');
  }
}

// ——— приём «Поделиться» из других приложений ———

async function handleShareTarget() {
  const p = new URLSearchParams(location.search);
  const title = p.get('title');
  const text = p.get('text');
  const url = p.get('url');
  if (!title && !text && !url) return null;
  history.replaceState(null, '', location.pathname);
  const body = [text, url].filter(Boolean).join('\n\n');
  return newNote({ title: title || '', body });
}

// ——— запуск ———

async function boot() {
  for (const [id, Cls] of Object.entries(PROVIDERS)) {
    const opt = document.createElement('option');
    opt.value = id;
    opt.textContent = Cls.label;
    el['provider-select'].append(opt);
  }

  state.settings = (await kv.get('settings')) || null;
  const vaultMeta = await kv.get('vaultMeta');

  if (state.settings) {
    el['provider-select'].value = state.settings.provider;
    renderProviderForm();
    try {
      state.provider = makeProvider(state.settings);
      state.vaultExists = !!vaultMeta;
      el['storage-state'].textContent = 'сохранено';
      el['storage-state'].className = 'pill pill-ok';
      unlockStepTwo();
    } catch {
      /* настройки битые — пользователь введёт заново */
    }
  } else {
    renderProviderForm();
  }

  // Ключ с прошлого запуска — открываем хранилище молча.
  const savedKey = state.provider ? await kv.get('cryptoKey') : null;
  if (savedKey) {
    state.key = savedKey;
    show('screen-list');
    await refreshList();
    doSync(true);
  }

  // Заметка из «Поделиться» ждёт разблокировки, чтобы попасть в облако.
  const shared = await handleShareTarget();
  if (shared) {
    await notes.put(shared);
    toast('Заметка принята — открой хранилище, чтобы отправить её в облако');
  }

  registerEvents();
  setupUpdates();
}

// Приложение обновляется само. Service worker берёт управление сразу (skipWaiting),
// а страница перезагружается один раз в момент смены — иначе на экране останется
// старый код с новыми файлами в кэше, и «обновилось или нет» превращается в гадание.
function setupUpdates() {
  if (!('serviceWorker' in navigator)) return;

  // На первом запуске контроллера ещё нет: service worker захватывает страницу
  // впервые, и перезагружаться незачем — код и так свежий. Перезагрузка нужна
  // только когда новая версия сменяет уже работавшую старую.
  const hadController = !!navigator.serviceWorker.controller;
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloading) return;
    reloading = true;
    location.reload();
  });

  navigator.serviceWorker.register('sw.js').then((reg) => {
    // Проверяем обновления при каждом запуске и раз в полчаса, пока приложение открыто.
    reg.update().catch(() => {});
    setInterval(() => reg.update().catch(() => {}), 30 * 60 * 1000);
  }).catch(() => {});
}

function registerEvents() {
  el['provider-select'].addEventListener('change', renderProviderForm);
  el['btn-test'].addEventListener('click', testStorage);

  el['btn-scan-key'].addEventListener('click', openKeyModal);
  el['modal-close'].addEventListener('click', closeKeyModal);
  el['btn-scan-camera'].addEventListener('click', startScan);
  el['btn-key-apply'].addEventListener('click', applyKeyFromInput);
  el['key-modal'].addEventListener('click', (e) => {
    if (e.target === el['key-modal']) closeKeyModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !el['key-modal'].hidden) closeKeyModal();
  });

  el.pass1.addEventListener('input', () => {
    if (state.vaultExists) return;
    const r = crypt.ratePassphrase(el.pass1.value);
    el['pass-strength'].textContent = el.pass1.value ? r.text : '';
    el['pass-strength'].className = `strength ${r.level}`;
  });
  el['btn-unlock'].addEventListener('click', doUnlock);
  el.pass2.addEventListener('keydown', (e) => { if (e.key === 'Enter') doUnlock(); });
  el.pass1.addEventListener('keydown', (e) => { if (e.key === 'Enter' && state.vaultExists) doUnlock(); });

  el.search.addEventListener('input', () => { state.query = el.search.value; refreshList(); });
  el['btn-sync'].addEventListener('click', () => doSync());
  el['btn-settings'].addEventListener('click', async () => { await renderSettings(); show('screen-settings'); });
  el['btn-new'].addEventListener('click', () => openEditor(newNote()));

  el['btn-back'].addEventListener('click', closeEditor);
  el['btn-delete'].addEventListener('click', deleteCurrent);
  el['btn-preview'].addEventListener('click', togglePreview);
  el.toolbar.addEventListener('click', (e) => {
    const btn = e.target.closest('.tool');
    if (btn) applyMarkdown(btn.dataset.md);
  });
  el['note-title'].addEventListener('input', scheduleSave);
  el['note-body'].addEventListener('input', scheduleSave);

  el['btn-settings-back'].addEventListener('click', () => show('screen-list'));
  el['btn-show-key'].addEventListener('click', () => {
    const key = accessKey();
    el['key-text'].value = key;
    el['qr-box'].innerHTML = '';
    try {
      el['qr-box'].append(qrSvg(key));
    } catch {
      el['qr-box'].textContent = 'Ключ слишком длинный для QR — скопируй строку';
    }
    el['key-box'].hidden = false;
  });
  el['btn-copy-key'].addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(el['key-text'].value);
      toast('Ключ скопирован');
    } catch {
      el['key-text'].select();
      toast('Скопируй выделенное вручную');
    }
  });
  el['import-files'].addEventListener('change', (e) => importFiles(e.target.files));
  el['btn-export-zip'].addEventListener('click', exportZip);
  el['btn-export-json'].addEventListener('click', exportJson);
  el['lock-on-start'].addEventListener('change', async (e) => {
    await kv.set('lockOnStart', e.target.checked);
    if (e.target.checked) await forgetKey();
    else if (state.key) await rememberKey(state.key);
    toast(e.target.checked ? 'Фраза будет запрашиваться при запуске' : 'Приложение будет открываться сразу');
  });
  el['btn-lock'].addEventListener('click', async () => {
    await forgetKey();
    location.reload();
  });
  el['btn-change-pass'].addEventListener('click', doChangePassphrase);
  el['btn-wipe'].addEventListener('click', async () => {
    if (!confirm('Стереть заметки, токен и настройки с этого устройства? В облаке всё останется.')) return;
    await wipeLocal();
    location.reload();
  });

  // Аппаратная кнопка «назад» на Android закрывает редактор, а не приложение.
  window.addEventListener('popstate', () => {
    if (el['screen-editor'].classList.contains('active')) closeEditor();
    else if (el['screen-settings'].classList.contains('active')) show('screen-list');
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      stopScan();
      saveCurrent();
    } else if (state.key) {
      doSync(true);
    }
  });
  window.addEventListener('online', () => doSync(true));
  setInterval(() => doSync(true), 5 * 60 * 1000);
}

boot();
