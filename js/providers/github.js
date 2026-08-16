// Провайдер синхронизации через GitHub Contents API.
//
// Почему Contents API, а не настоящий git: полноценный git-клиент в браузере — это
// мегабайты кода и работа с packfiles. Contents API даёт ровно то, что нужно
// (чтение/запись/удаление файла с проверкой sha), при этом история коммитов
// остаётся настоящей и репозиторий можно склонировать обычным git.
//
// Токен: fine-grained personal access token с доступом Contents: Read and write
// к одному-единственному репозиторию. Ничего больше приложение не запрашивает.

import { SyncProvider, ConflictError } from './base.js';

const API = 'https://api.github.com';

export class GitHubProvider extends SyncProvider {
  static id = 'github';
  static label = 'GitHub';
  static fields = [
    { key: 'owner', label: 'Владелец', placeholder: 'твой-логин', required: true },
    { key: 'repo', label: 'Репозиторий', placeholder: 'my-notes', required: true },
    { key: 'branch', label: 'Ветка', placeholder: 'main', required: false },
    {
      key: 'token',
      label: 'Personal access token',
      placeholder: 'github_pat_...',
      type: 'password',
      required: true,
      hint: 'Fine-grained токен, доступ Contents: Read and write только к этому репозиторию',
    },
  ];
  static howto = {
    summary: 'Как получить токен GitHub',
    steps: [
      'Создай приватный репозиторий, например my-notes.',
      'Открой github.com/settings/personal-access-tokens → Generate new token.',
      'Repository access → Only select repositories → выбери свой репозиторий.',
      'Permissions → Repository permissions → Contents: Read and write.',
      'Скопируй токен (github_pat_…) и вставь в поле выше.',
    ],
    note: 'Токен хранится только на этом устройстве и уходит исключительно на api.github.com.',
  };

  get branch() {
    return this.config.branch || 'main';
  }

  url(path) {
    const { owner, repo } = this.config;
    const clean = path.split('/').map(encodeURIComponent).join('/');
    return `${API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${clean}`;
  }

  async request(url, options = {}) {
    let res;
    try {
      res = await fetch(url, {
        ...options,
        headers: {
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          Authorization: `Bearer ${this.config.token}`,
          ...(options.body ? { 'Content-Type': 'application/json' } : {}),
          ...options.headers,
        },
      });
    } catch {
      throw new Error('Нет связи с GitHub — проверь интернет');
    }

    if (res.status === 401) throw new Error('GitHub отклонил токен (401). Проверь или пересоздай его');
    if (res.status === 403) {
      const remaining = res.headers.get('x-ratelimit-remaining');
      if (remaining === '0') throw new Error('Исчерпан лимит запросов GitHub, попробуй через несколько минут');
      // 403 на fine-grained токене чаще всего означает не отсутствие Contents,
      // а не выданное право Metadata или невыбранный репозиторий. Гадать не нужно:
      // GitHub сам сообщает требуемое право в заголовке x-accepted-github-permissions.
      let detail = '';
      try {
        detail = (await res.json()).message || '';
      } catch {
        /* тело не JSON */
      }
      const needed = res.headers.get('x-accepted-github-permissions');
      const scopes = res.headers.get('x-oauth-scopes');
      throw new Error(
        `GitHub отказал в доступе (403)${detail ? `: ${detail}` : ''}.` +
          (needed ? ` Требуется право: ${needed}.` : '') +
          (scopes !== null ? ` У токена есть: ${scopes || 'ничего'}.` : '') +
          ' Проверь у токена Repository access и права Contents: Read and write'
      );
    }
    if (res.status === 409 || res.status === 422) {
      throw new ConflictError('В облаке более свежая версия файла');
    }
    if (res.status === 404) return null;
    if (!res.ok) {
      let detail = '';
      try {
        detail = (await res.json()).message || '';
      } catch {
        /* тело не JSON — не страшно */
      }
      throw new Error(`GitHub вернул ошибку ${res.status}${detail ? `: ${detail}` : ''}`);
    }
    if (res.status === 204) return {};
    return res.json();
  }

  async testConnection() {
    const { owner, repo } = this.config;
    const info = await this.request(
      `${API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`
    );
    if (!info) throw new Error('Репозиторий не найден. Проверь владельца, название и права токена');
    // Поле permissions.push описывает права ВЛАДЕЛЬЦА репозитория, а не выданные
    // токену, поэтому у fine-grained токена без Contents: write оно всё равно true.
    // Полагаться на него нельзя — запись проверяем настоящей записью.
    await this.checkWritable();
    if (!info.private) {
      return `Подключено к ${info.full_name}. Внимание: репозиторий публичный — зашифрованные файлы видны всем`;
    }
    return `Подключено к приватному ${info.full_name}`;
  }

  // Проверяет право на запись единственным способом, которому можно верить, —
  // пробной записью. Делается только при первом подключении, пока хранилища нет:
  // если vault.json уже лежит в репозитории, запись туда заведомо проходила.
  // От чьего имени выпущен токен. Нужно для диагностики: токен, созданный под другим
  // аккаунтом, видит чужой публичный репозиторий, но писать в него, конечно, не может.
  async tokenOwner() {
    try {
      const me = await this.request(`${API}/user`);
      return me?.login || null;
    } catch {
      return null;
    }
  }

  async checkWritable() {
    if (await this.getFile('cryptonotes/vault.json')) return;

    const probePath = 'cryptonotes/.write-probe';
    const existing = await this.getFile(probePath).catch(() => null);
    let sha;
    try {
      ({ sha } = await this.putFile(
        probePath,
        { probe: 'проверка доступа на запись' },
        existing?.sha || null,
        'cryptonotes: проверка доступа на запись'
      ));
    } catch (e) {
      const owner = await this.tokenOwner();
      const whose =
        owner && owner.toLowerCase() !== String(this.config.owner).toLowerCase()
          ? ` Внимание: токен выпущен от имени «${owner}», а репозиторий указан у «${this.config.owner}» — скорее всего токен создан не под тем аккаунтом.`
          : owner
            ? ` Токен выпущен от имени «${owner}» — аккаунт верный, значит не хватает именно права Contents: Read and write.`
            : '';
      throw new Error(`Чтение работает, а запись нет. ${e.message}${whose}`);
    }
    // Пробный файл сразу убираем; неудача уборки не повод считать проверку провальной.
    await this.delFile(probePath, sha, 'cryptonotes: удаление пробного файла').catch(() => {});
  }

  async getFile(path) {
    const meta = await this.request(`${this.url(path)}?ref=${encodeURIComponent(this.branch)}`);
    if (!meta) return null;

    let b64 = meta.content;
    // Contents API не отдаёт содержимое файлов больше 1 МБ — берём блоб по sha.
    if (!b64 && meta.sha) {
      const { owner, repo } = this.config;
      const blob = await this.request(
        `${API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/blobs/${meta.sha}`
      );
      b64 = blob?.content;
    }
    if (!b64) throw new Error(`Не удалось прочитать ${path}`);

    const json = new TextDecoder().decode(base64ToBytes(b64));
    return { data: JSON.parse(json), sha: meta.sha };
  }

  async putFile(path, data, sha, message) {
    const bytes = new TextEncoder().encode(JSON.stringify(data, null, 1));
    const res = await this.request(this.url(path), {
      method: 'PUT',
      body: JSON.stringify({
        message: message || `cryptonotes: обновление ${path}`,
        content: bytesToBase64(bytes),
        branch: this.branch,
        ...(sha ? { sha } : {}),
      }),
    });
    if (!res?.content?.sha) throw new Error(`Не удалось записать ${path}`);
    return { sha: res.content.sha };
  }

  async delFile(path, sha, message) {
    await this.request(this.url(path), {
      method: 'DELETE',
      body: JSON.stringify({
        message: message || `cryptonotes: удаление ${path}`,
        sha,
        branch: this.branch,
      }),
    });
  }

  async listDir(path) {
    const items = await this.request(`${this.url(path)}?ref=${encodeURIComponent(this.branch)}`);
    if (!items) return [];
    if (!Array.isArray(items)) throw new Error(`${path} — это файл, а не папка`);
    return items
      .filter((i) => i.type === 'file')
      .map((i) => ({ name: i.name, path: i.path, sha: i.sha }));
  }
}

function base64ToBytes(b64) {
  const s = atob(b64.replace(/\s+/g, ''));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

function bytesToBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}
