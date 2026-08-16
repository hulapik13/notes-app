// Синхронизация хранилища с облаком.
//
// Раскладка в репозитории:
//   cryptonotes/vault.json          — параметры KDF и проверочный токен (НЕ секрет)
//   cryptonotes/notes/<uuid>.json   — заметка целиком в зашифрованном виде
//
// Индексного файла намеренно нет. Список файлов и их sha даёт сам провайдер, а sha
// служит признаком «изменилось ли в облаке». Один общий индекс пришлось бы
// перезаписывать при каждом сохранении — это гарантированный конфликт при работе
// с двух устройств. Цена решения: при первом входе скачиваются все заметки, что
// всё равно необходимо, раз заголовки зашифрованы.
//
// Разрешение конфликтов: локальная версия побеждает, но облачная НЕ теряется —
// она сохраняется отдельной заметкой с пометкой «конфликт». Молча ничего не удаляем.

import { GitHubProvider } from './providers/github.js';
import { YandexDiskProvider } from './providers/yandex.js';
import { ConflictError } from './providers/base.js';
import * as crypt from './crypto.js';
import { kv, notes, newNote } from './store.js';

export const PROVIDERS = { github: GitHubProvider, yandex: YandexDiskProvider };

const ROOT = 'cryptonotes';
const VAULT_PATH = `${ROOT}/vault.json`;
const NOTES_DIR = `${ROOT}/notes`;
const TOMBSTONE_TTL = 30 * 24 * 3600 * 1000; // надгробия живут 30 дней

export function makeProvider(settings) {
  const Cls = PROVIDERS[settings?.provider];
  if (!Cls) throw new Error('Провайдер синхронизации не настроен');
  return new Cls(settings.config || {});
}

// ——— Хранилище: создание и открытие ———

// Читает vault.json из облака; если его нет — создаёт новое хранилище.
// Возвращает { key, meta, created }.
export async function openVault(provider, passphrase) {
  let remote = null;
  try {
    remote = await provider.getFile(VAULT_PATH);
  } catch (e) {
    if (!(e instanceof TypeError)) throw e;
  }

  if (remote) {
    const meta = remote.data;
    if (meta.v !== 1) throw new Error('Хранилище создано более новой версией приложения');
    const key = await crypt.deriveKey(passphrase, meta.kdf);
    if (!(await crypt.checkVerifier(key, meta.verifier))) {
      throw new Error('Неверная парольная фраза');
    }
    await kv.set('vaultMeta', meta);
    return { key, meta, created: false };
  }

  // Хранилища ещё нет — создаём.
  const kdf = crypt.newKdfParams();
  const key = await crypt.deriveKey(passphrase, kdf);
  const meta = {
    v: 1,
    app: 'cryptonotes',
    kdf,
    verifier: await crypt.makeVerifier(key),
    createdAt: new Date().toISOString(),
    note: 'Файлы в notes/ зашифрованы AES-256-GCM. Без парольной фразы их не восстановить.',
  };
  await provider.putFile(VAULT_PATH, meta, null, 'cryptonotes: создание хранилища');
  await kv.set('vaultMeta', meta);
  return { key, meta, created: true };
}

// Открытие без сети — по сохранённым локально параметрам KDF.
export async function openVaultOffline(passphrase) {
  const meta = await kv.get('vaultMeta');
  if (!meta) throw new Error('Нет сохранённых параметров хранилища — нужен вход при работающей сети');
  const key = await crypt.deriveKey(passphrase, meta.kdf);
  if (!(await crypt.checkVerifier(key, meta.verifier))) throw new Error('Неверная парольная фраза');
  return { key, meta };
}

// ——— Синхронизация ———

const notePath = (id) => `${NOTES_DIR}/${id}.json`;

function toPayload(n) {
  return { title: n.title, body: n.body, created: n.created, updated: n.updated };
}

async function pull(provider, key, id, sha) {
  const file = await provider.getFile(notePath(id));
  if (!file) return null;
  const data = await crypt.decryptJSON(key, file.data);
  return {
    id,
    title: data.title || '',
    body: data.body || '',
    created: data.created || Date.now(),
    updated: data.updated || Date.now(),
    deleted: false,
    deletedAt: null,
    dirty: false,
    remoteSha: file.sha || sha,
    syncedUpdated: data.updated || 0,
  };
}

async function push(provider, key, note, sha) {
  const payload = await crypt.encryptJSON(key, toPayload(note));
  const res = await provider.putFile(
    notePath(note.id),
    payload,
    sha,
    `cryptonotes: ${sha ? 'обновление' : 'новая заметка'} ${note.id.slice(0, 8)}`
  );
  return { ...note, dirty: false, remoteSha: res.sha, syncedUpdated: note.updated };
}

/**
 * Полный проход синхронизации.
 * @param {(msg: string) => void} onProgress
 * @returns {Promise<{pulled:number, pushed:number, deleted:number, conflicts:number}>}
 */
export async function syncAll(provider, key, onProgress = () => {}) {
  const stats = { pulled: 0, pushed: 0, deleted: 0, conflicts: 0 };

  onProgress('Читаю список в облаке…');
  const remoteFiles = await provider.listDir(NOTES_DIR);
  const remote = new Map();
  for (const f of remoteFiles) {
    const m = f.name.match(/^(.+)\.json$/);
    if (m) remote.set(m[1], f.sha);
  }

  const local = await notes.all();
  const byId = new Map(local.map((n) => [n.id, n]));
  const writes = [];
  const purges = [];

  // 1. Всё, что есть в облаке.
  for (const [id, sha] of remote) {
    const mine = byId.get(id);

    if (!mine) {
      onProgress(`Загружаю заметку ${stats.pulled + 1}…`);
      const fetched = await pull(provider, key, id, sha);
      if (fetched) {
        writes.push(fetched);
        stats.pulled++;
      }
      continue;
    }

    const remoteChanged = sha !== mine.remoteSha;

    if (!remoteChanged) {
      if (mine.deleted) {
        await provider.delFile(notePath(id), sha, `cryptonotes: удаление ${id.slice(0, 8)}`);
        purges.push(id);
        stats.deleted++;
      } else if (mine.dirty) {
        writes.push(await push(provider, key, mine, sha));
        stats.pushed++;
      }
      continue;
    }

    // В облаке новее нашего последнего известного состояния.
    if (mine.deleted) {
      // Кто-то правил заметку уже после того, как мы её удалили — правка важнее
      // удаления, восстанавливаем.
      const fetched = await pull(provider, key, id, sha);
      if (fetched) {
        writes.push(fetched);
        stats.pulled++;
      }
      continue;
    }

    if (!mine.dirty) {
      const fetched = await pull(provider, key, id, sha);
      if (fetched) {
        writes.push(fetched);
        stats.pulled++;
      }
      continue;
    }

    // Настоящий конфликт: правили и здесь, и там. Сохраняем обе версии.
    const theirs = await pull(provider, key, id, sha);
    if (theirs) {
      writes.push(
        newNote({
          title: `${theirs.title || 'Без названия'} (конфликт с другого устройства)`,
          body: theirs.body,
          created: theirs.created,
          updated: Date.now(),
        })
      );
      stats.conflicts++;
    }
    writes.push(await push(provider, key, mine, sha));
    stats.pushed++;
  }

  // 2. Локальное, чего в облаке нет.
  for (const mine of local) {
    if (remote.has(mine.id)) continue;

    if (mine.deleted) {
      purges.push(mine.id); // удалено уже везде
      continue;
    }
    if (mine.remoteSha && !mine.dirty) {
      // Было в облаке, там удалили, локально мы не трогали — принимаем удаление.
      purges.push(mine.id);
      stats.deleted++;
      continue;
    }
    onProgress(`Отправляю заметку ${stats.pushed + 1}…`);
    writes.push(await push(provider, key, mine, null));
    stats.pushed++;
  }

  // 3. Записываем результат одной транзакцией и чистим просроченные надгробия.
  if (writes.length) await notes.putMany(writes);
  for (const id of purges) await notes.purge(id);

  const now = Date.now();
  for (const n of await notes.all()) {
    if (n.deleted && !n.dirty && n.deletedAt && now - n.deletedAt > TOMBSTONE_TTL) {
      await notes.purge(n.id);
    }
  }

  await kv.set('lastSync', now);
  return stats;
}

/**
 * Смена парольной фразы: перешифровывает все заметки новым ключом.
 *
 * Порядок важен. Сначала выравниваем локальное состояние с облаком, затем
 * перезаписываем заметки, и только последним — vault.json. При обрыве связи
 * посередине старый vault.json остаётся действующим, а часть заметок окажется
 * зашифрована новым ключом: повторный запуск операции с той же новой фразой
 * доводит дело до конца. Обратный порядок оставил бы хранилище, ключ от которого
 * не подходит ни к чему.
 */
export async function changePassphrase(provider, oldKey, newPassphrase, onProgress = () => {}) {
  onProgress('Синхронизирую перед сменой фразы…');
  await syncAll(provider, oldKey, onProgress);

  const kdf = crypt.newKdfParams();
  const newKey = await crypt.deriveKey(newPassphrase, kdf);

  const all = (await notes.all()).filter((n) => !n.deleted);
  let done = 0;
  for (const n of all) {
    onProgress(`Перешифровываю ${++done} из ${all.length}…`);
    const payload = await crypt.encryptJSON(newKey, toPayload(n));
    const res = await provider.putFile(
      notePath(n.id),
      payload,
      n.remoteSha,
      `cryptonotes: смена ключа ${n.id.slice(0, 8)}`
    );
    await notes.put({ ...n, remoteSha: res.sha, dirty: false, syncedUpdated: n.updated });
  }

  onProgress('Обновляю параметры хранилища…');
  const current = await provider.getFile(VAULT_PATH);
  const meta = {
    ...(current?.data || { v: 1, app: 'cryptonotes', createdAt: new Date().toISOString() }),
    v: 1,
    kdf,
    verifier: await crypt.makeVerifier(newKey),
    rekeyedAt: new Date().toISOString(),
  };
  await provider.putFile(VAULT_PATH, meta, current?.sha || null, 'cryptonotes: смена парольной фразы');
  await kv.set('vaultMeta', meta);
  return newKey;
}

export { ConflictError };
