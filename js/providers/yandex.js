// Провайдер синхронизации через Яндекс.Диск (REST API).
//
// API отдаёт заголовки CORS, поэтому приложение обращается к нему прямо из браузера,
// без промежуточного сервера — как и в случае с GitHub.
//
// Отличия от GitHub, о которых стоит помнить:
//
//   * Загрузка двухэтапная: сначала запрашивается одноразовая ссылка, потом файл
//     кладётся по ней. Скачивание устроено так же.
//   * Признаком «файл изменился» служит md5 содержимого — своего аналога git sha
//     здесь нет.
//   * Атомарной записи «перезапиши, только если версия та же» в API нет. Мы
//     проверяем md5 непосредственно перед загрузкой; окно между проверкой и записью
//     остаётся, поэтому одновременная правка одной заметки с двух устройств в одну
//     и ту же секунду может потерять одну из версий. У GitHub такого окна нет —
//     там sha проверяет сам сервер.
//   * Удалённые файлы уезжают в корзину Диска, а не стираются насовсем.

import { SyncProvider, ConflictError } from './base.js';

const API = 'https://cloud-api.yandex.net/v1/disk';

export class YandexDiskProvider extends SyncProvider {
  static id = 'yandex';
  static label = 'Яндекс.Диск';
  static fields = [
    {
      key: 'token',
      label: 'OAuth-токен',
      placeholder: 'y0_AgAAAA...',
      type: 'password',
      required: true,
    },
    {
      key: 'folder',
      label: 'Папка на Диске',
      placeholder: 'app:/',
      required: false,
      hint: 'app:/ — отдельная папка приложения, самый безопасный вариант. Можно указать и disk:/Заметки',
    },
  ];
  static howto = {
    summary: 'Как получить токен Яндекс.Диска',
    steps: [
      'Открой oauth.yandex.ru и нажми «Создать приложение».',
      'Платформа — «Веб-сервисы», Redirect URI — https://oauth.yandex.ru/verification_code',
      'В доступах отметь «Доступ к папке приложения на Диске» (cloud_api:disk.app_folder).',
      'Сохрани приложение и скопируй его ClientID.',
      'Открой в браузере: https://oauth.yandex.ru/authorize?response_type=token&client_id=ВСТАВЬ_CLIENT_ID',
      'Подтверди доступ — Яндекс покажет токен. Скопируй его в поле выше.',
    ],
    note: 'С доступом только к папке приложения токен не даёт читать остальной твой Диск.',
  };

  get base() {
    const f = (this.config.folder || 'app:/').trim();
    return f.endsWith('/') ? f : f + '/';
  }

  full(path) {
    return this.base + path.replace(/^\/+/, '');
  }

  async request(url, options = {}) {
    let res;
    try {
      res = await fetch(url, {
        ...options,
        headers: {
          Accept: 'application/json',
          Authorization: `OAuth ${this.config.token}`,
          ...options.headers,
        },
      });
    } catch {
      throw new Error('Нет связи с Яндекс.Диском — проверь интернет');
    }

    if (res.status === 401) throw new Error('Яндекс отклонил токен (401). Скорее всего он истёк — получи новый');
    if (res.status === 403) throw new Error('Доступ запрещён (403). У токена нет прав на эту папку');
    if (res.status === 404) return null;
    if (res.status === 409) throw new ConflictError('Конфликт на Диске');
    if (res.status === 423) throw new Error('Файл заблокирован Диском, повтори через минуту');
    if (res.status === 429) throw new Error('Слишком много запросов к Диску, попробуй чуть позже');
    if (res.status === 507) throw new Error('На Диске закончилось место');
    if (!res.ok) {
      let detail = '';
      try {
        detail = (await res.json()).message || '';
      } catch {
        /* тело не JSON */
      }
      throw new Error(`Яндекс.Диск вернул ошибку ${res.status}${detail ? `: ${detail}` : ''}`);
    }
    if (res.status === 204) return {};
    return res.json();
  }

  resUrl(path, extra = '') {
    return `${API}/resources?path=${encodeURIComponent(this.full(path))}${extra}`;
  }

  async testConnection() {
    const info = await this.request(`${API}/`);
    if (!info) throw new Error('Диск не отвечает — проверь токен');
    const free = info.total_space && info.used_space
      ? ` Свободно ${Math.round((info.total_space - info.used_space) / 1073741824)} ГБ.`
      : '';
    // Заодно проверяем, что запись действительно разрешена.
    await this.ensureDir('cryptonotes');
    return `Подключено к Яндекс.Диску, папка ${this.base}${free}`;
  }

  // Создаёт папку, если её нет. Существующая папка даёт 409 — это не ошибка.
  // Результат запоминается: иначе на каждое сохранение заметки уходило бы два
  // лишних запроса к Диску ради папок, которые заведомо уже созданы.
  async ensureDir(path) {
    this.knownDirs ||= new Set();
    if (this.knownDirs.has(path)) return;
    try {
      await this.request(this.resUrl(path), { method: 'PUT' });
    } catch (e) {
      if (!(e instanceof ConflictError)) throw e;
    }
    this.knownDirs.add(path);
  }

  async meta(path) {
    return this.request(this.resUrl(path, '&fields=name,path,type,md5,modified'));
  }

  async getFile(path) {
    const info = await this.meta(path);
    if (!info) return null;
    const link = await this.request(`${API}/resources/download?path=${encodeURIComponent(this.full(path))}`);
    if (!link?.href) throw new Error(`Не удалось получить ссылку на ${path}`);

    let res;
    try {
      res = await fetch(link.href);
    } catch {
      throw new Error('Не удалось скачать файл с Диска');
    }
    if (!res.ok) throw new Error(`Скачивание ${path} не удалось (${res.status})`);
    return { data: await res.json(), sha: info.md5 };
  }

  async putFile(path, data, sha, _message) {
    // Проверка «версия не изменилась» — не атомарная, но ловит обычные расхождения.
    if (sha) {
      const info = await this.meta(path);
      if (info && info.md5 !== sha) throw new ConflictError('На Диске более свежая версия файла');
    }

    const dir = path.split('/').slice(0, -1).join('/');
    if (dir) {
      // Создаём цепочку папок: Диск не делает это сам.
      const parts = dir.split('/');
      for (let i = 1; i <= parts.length; i++) await this.ensureDir(parts.slice(0, i).join('/'));
    }

    const link = await this.request(
      `${API}/resources/upload?path=${encodeURIComponent(this.full(path))}&overwrite=true`
    );
    if (!link?.href) throw new Error(`Не удалось получить ссылку для загрузки ${path}`);

    let res;
    try {
      res = await fetch(link.href, {
        method: link.method || 'PUT',
        body: JSON.stringify(data, null, 1),
        headers: { 'Content-Type': 'application/json' },
      });
    } catch {
      throw new Error('Не удалось отправить файл на Диск');
    }
    if (!res.ok) throw new Error(`Загрузка ${path} не удалась (${res.status})`);

    const info = await this.meta(path);
    return { sha: info?.md5 || null };
  }

  async delFile(path, _sha, _message) {
    // permanently=false — файл уходит в корзину Диска, откуда его можно вернуть.
    await this.request(this.resUrl(path, '&permanently=false'), { method: 'DELETE' });
  }

  async listDir(path) {
    const out = [];
    const limit = 200;
    for (let offset = 0; ; offset += limit) {
      const info = await this.request(
        this.resUrl(path, `&limit=${limit}&offset=${offset}&fields=_embedded.items.name,_embedded.items.type,_embedded.items.md5,_embedded.total`)
      );
      if (!info) return out; // папки ещё нет — считаем пустой
      const items = info._embedded?.items || [];
      for (const it of items) {
        if (it.type === 'file') out.push({ name: it.name, path: `${path}/${it.name}`, sha: it.md5 });
      }
      if (items.length < limit) return out;
    }
  }
}
