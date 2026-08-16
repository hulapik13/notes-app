// Криптография хранилища.
//
// Модель:
//   passphrase --PBKDF2-SHA256--> masterKey (AES-256-GCM, non-extractable)
//   каждая запись шифруется своим случайным IV (12 байт)
//
// Формат зашифрованного файла (JSON, чтобы был читаем в репозитории и версионируем):
//   { "v": 1, "iv": "<b64>", "ct": "<b64>" }
// Параметры KDF лежат отдельно, в vault.json — они одни на всё хранилище.
//
// Почему PBKDF2, а не Argon2id: PBKDF2 встроен в WebCrypto, то есть выполняется
// нативным кодом браузера и не требует ни одной внешней зависимости. Для приложения,
// где вся безопасность держится на том, что код можно прочитать глазами, это важнее
// формально более стойкого KDF, который пришлось бы тащить wasm-блобом.
// Поле kdf в vault.json версионировано — переход на Argon2id возможен без слома
// существующих хранилищ.

const KDF_DEFAULT = Object.freeze({
  name: 'PBKDF2-SHA256',
  iterations: 600000, // ориентир OWASP для PBKDF2-HMAC-SHA256
  saltBytes: 16,
});

const enc = new TextEncoder();
const dec = new TextDecoder();

export function randomBytes(n) {
  return crypto.getRandomValues(new Uint8Array(n));
}

export function toB64(bytes) {
  let s = '';
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < arr.length; i++) s += String.fromCharCode(arr[i]);
  return btoa(s);
}

export function fromB64(b64) {
  const s = atob(b64.replace(/\s+/g, ''));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

export function newKdfParams() {
  return {
    name: KDF_DEFAULT.name,
    iterations: KDF_DEFAULT.iterations,
    salt: toB64(randomBytes(KDF_DEFAULT.saltBytes)),
  };
}

// Выводит мастер-ключ из парольной фразы. Ключ non-extractable: даже код приложения
// не может достать из него байты, только шифровать и расшифровывать.
export async function deriveKey(passphrase, kdf) {
  if (kdf.name !== 'PBKDF2-SHA256') {
    throw new Error(`Неизвестный KDF: ${kdf.name}. Обнови приложение.`);
  }
  const base = await crypto.subtle.importKey(
    'raw', enc.encode(passphrase.normalize('NFKC')), 'PBKDF2', false, ['deriveKey']
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: fromB64(kdf.salt), iterations: kdf.iterations, hash: 'SHA-256' },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function encryptJSON(key, obj) {
  const iv = randomBytes(12);
  const pt = enc.encode(JSON.stringify(obj));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, pt);
  return { v: 1, iv: toB64(iv), ct: toB64(ct) };
}

export async function decryptJSON(key, payload) {
  if (!payload || payload.v !== 1) throw new Error('Неподдерживаемый формат файла');
  const iv = fromB64(payload.iv);
  const ct = fromB64(payload.ct);
  let pt;
  try {
    pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct);
  } catch {
    // GCM не различает «не тот ключ» и «файл повреждён» — сообщаем обе версии.
    throw new Error('Не удалось расшифровать: неверная парольная фраза или файл повреждён');
  }
  return JSON.parse(dec.decode(pt));
}

// Проверочный токен: позволяет мгновенно сказать «пароль неверный», не скачивая
// и не расшифровывая ни одной заметки. Внутри — только константа и случайный nonce,
// никакой информации о содержимом хранилища.
const VERIFIER_PLAINTEXT = 'cryptonotes-vault-verifier-v1';

export async function makeVerifier(key) {
  return encryptJSON(key, { magic: VERIFIER_PLAINTEXT, nonce: toB64(randomBytes(16)) });
}

export async function checkVerifier(key, verifier) {
  try {
    const obj = await decryptJSON(key, verifier);
    return obj.magic === VERIFIER_PLAINTEXT;
  } catch {
    return false;
  }
}

// Оценка стойкости парольной фразы. Намеренно грубая: задача — отсечь «12345678»,
// а не выдать точную энтропию.
export function ratePassphrase(p) {
  const len = p.length;
  const classes = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^\w\s]/, /[Ѐ-ӿ]/].filter((r) => r.test(p)).length;
  const words = p.trim().split(/\s+/).filter(Boolean).length;
  if (len < 8) return { level: 'weak', text: 'Слишком короткая — минимум 8 символов' };
  if (len < 12 && classes < 3) return { level: 'weak', text: 'Слабая — добавь длины или разных символов' };
  if (words >= 4 && len >= 20) return { level: 'strong', text: 'Хорошая парольная фраза' };
  if (len >= 16 && classes >= 3) return { level: 'strong', text: 'Надёжная' };
  return { level: 'medium', text: 'Сойдёт, но лучше длиннее — фраза из 4+ слов' };
}
