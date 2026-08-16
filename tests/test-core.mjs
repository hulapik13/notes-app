// Проверка модулей, не зависящих от DOM: crypto, qr, zip, markdown.
import * as crypt from '../js/crypto.js';
import { qrMatrix } from '../js/qr.js';
import { makeZip } from '../js/zip.js';
import { renderMarkdown } from '../js/markdown.js';
import { writeFileSync } from 'node:fs';

let fails = 0;
const ok = (name, cond, extra = '') => {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
  if (!cond) fails++;
};

// ——— crypto ———
const kdf = { ...crypt.newKdfParams(), iterations: 5000 }; // ускоряем тест
const key = await crypt.deriveKey('рыжий кот украл четыре сосиски', kdf);
const payload = await crypt.encryptJSON(key, { title: 'Привет', body: 'текст 🔒\nвторая строка' });
const back = await crypt.decryptJSON(key, payload);
ok('шифрование/расшифровка возвращают исходный объект', back.title === 'Привет' && back.body.includes('🔒'));
ok('шифротекст не содержит открытого текста', !JSON.stringify(payload).includes('Привет'));

const wrongKey = await crypt.deriveKey('другая фраза', kdf);
let threw = false;
try { await crypt.decryptJSON(wrongKey, payload); } catch { threw = true; }
ok('чужой ключ не расшифровывает', threw);

const ver = await crypt.makeVerifier(key);
ok('верификатор принимает верный ключ', await crypt.checkVerifier(key, ver));
ok('верификатор отвергает неверный ключ', !(await crypt.checkVerifier(wrongKey, ver)));

const p1 = await crypt.encryptJSON(key, { a: 1 });
const p2 = await crypt.encryptJSON(key, { a: 1 });
ok('одинаковые данные дают разный шифротекст (IV случайный)', p1.ct !== p2.ct && p1.iv !== p2.iv);

ok('base64 туда-обратно', (() => {
  const b = crypt.randomBytes(300);
  const r = crypt.fromB64(crypt.toB64(b));
  return b.every((v, i) => v === r[i]);
})());

ok('слабый пароль отвергается', crypt.ratePassphrase('12345').level === 'weak');
ok('длинная фраза считается надёжной', crypt.ratePassphrase('рыжий кот украл четыре сосиски').level === 'strong');

// ——— markdown ———
const html = renderMarkdown('# Заголовок\n\n<script>alert(1)</script>\n\n- пункт\n- [x] сделано\n\n`код`');
ok('markdown экранирует HTML', !html.includes('<script>') && html.includes('&lt;script&gt;'));
ok('markdown рендерит заголовок и список', html.includes('<h1>') && html.includes('<li>'));
const link = renderMarkdown('[зло](javascript:alert(1)) и [добро](https://example.com)');
ok('javascript: ссылки не превращаются в <a>', !link.includes('href="javascript') && link.includes('https://example.com'));

// ——— zip ———
const blob = makeZip([
  { name: 'заметка-1.md', content: '# Привет\n\nтекст' },
  { name: 'note-2.md', content: 'x'.repeat(1000) },
]);
const buf = Buffer.from(await blob.arrayBuffer());
writeFileSync('./test.zip', buf);
ok('zip начинается с сигнатуры PK', buf[0] === 0x50 && buf[1] === 0x4b);

// ——— qr ———
const key1 = 'cnk1:' + crypt.toB64(crypt.randomBytes(180)).replace(/\+/g, '-').replace(/\//g, '_');
const m = qrMatrix(key1);
ok('qr: матрица квадратная и версия правдоподобна', m.length === m[0].length && (m.length - 17) % 4 === 0, `size=${m.length}`);
ok('qr: поисковый узор в левом верхнем углу', m[0].slice(0, 7).join('') === '1111111' && m[1].slice(0, 7).join('') === '1000001');
writeFileSync(
  './qr-mine.json',
  JSON.stringify({ text: key1, matrix: m })
);

// короткая строка тоже должна кодироваться
const small = qrMatrix('привет');
ok('qr: короткий текст даёт версию 1-3', small.length <= 29, `size=${small.length}`);
writeFileSync(
  './qr-small.json',
  JSON.stringify({ text: 'привет', matrix: small })
);

console.log(fails ? `\n${fails} проверок провалено` : '\nвсе проверки пройдены');
process.exit(fails ? 1 : 0);
