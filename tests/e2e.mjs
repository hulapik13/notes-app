// Сквозной тест в настоящем браузере: настройка → создание хранилища → заметка →
// синхронизация → «новый телефон» (чистый профиль) → расшифровка тех же заметок.
// GitHub подменён на фальшивый сервер в памяти теста.

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const ROOT = new URL('..', import.meta.url).pathname;
const PORT = 8791;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const rel = url.pathname === '/' ? '/index.html' : url.pathname;
  try {
    const buf = await readFile(path.join(ROOT, rel));
    res.writeHead(200, { 'Content-Type': MIME[path.extname(rel)] || 'application/octet-stream' });
    res.end(buf);
  } catch {
    res.writeHead(404);
    res.end('not found');
  }
});
await new Promise((r) => server.listen(PORT, r));

// ——— фальшивый GitHub ———
const repoFiles = new Map(); // path -> { content(base64), sha }
let shaCounter = 0;
const nextSha = () => `sha${++shaCounter}`.padEnd(40, '0');

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,PUT,DELETE,OPTIONS',
  'Access-Control-Allow-Headers': '*',
};

function githubRespond(urlStr, method, bodyStr) {
  const u = new URL(urlStr);
  const p = u.pathname;
  const json = (status, obj) => ({
    status,
    contentType: 'application/json',
    headers: CORS,
    body: JSON.stringify(obj),
  });
  if (method === 'OPTIONS') return { status: 204, headers: CORS, body: '' };

  if (/^\/repos\/[^/]+\/[^/]+$/.test(p)) {
    return json(200, { full_name: 'tester/notes', private: true, permissions: { push: true } });
  }
  const m = p.match(/^\/repos\/[^/]+\/[^/]+\/contents\/(.*)$/);
  if (m) {
    const filePath = decodeURIComponent(m[1]);
    if (method === 'GET') {
      if (repoFiles.has(filePath)) {
        const f = repoFiles.get(filePath);
        return json(200, { type: 'file', path: filePath, sha: f.sha, content: f.content, size: 10 });
      }
      // папка?
      const children = [...repoFiles.keys()].filter((k) => k.startsWith(filePath + '/'));
      if (children.length) {
        return json(200, children.map((k) => ({
          type: 'file', name: k.split('/').pop(), path: k, sha: repoFiles.get(k).sha,
        })));
      }
      return json(404, { message: 'Not Found' });
    }
    if (method === 'PUT') {
      const body = JSON.parse(bodyStr);
      const existing = repoFiles.get(filePath);
      if (existing && body.sha !== existing.sha) return json(409, { message: 'sha mismatch' });
      if (!existing && body.sha) return json(422, { message: 'file gone' });
      const sha = nextSha();
      repoFiles.set(filePath, { content: body.content, sha });
      return json(200, { content: { sha, path: filePath } });
    }
    if (method === 'DELETE') {
      const body = JSON.parse(bodyStr);
      const existing = repoFiles.get(filePath);
      if (!existing) return json(404, { message: 'Not Found' });
      if (body.sha !== existing.sha) return json(409, { message: 'sha mismatch' });
      repoFiles.delete(filePath);
      return json(200, { commit: {} });
    }
  }
  return json(404, { message: 'Not Found' });
}

const browser = await puppeteer.launch({
  executablePath: '/usr/bin/google-chrome',
  headless: 'new',
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});

let fails = 0;
const ok = (name, cond, extra = '') => {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
  if (!cond) fails++;
};

async function newPage(ctx) {
  const page = await ctx.newPage();
  await page.setViewport({ width: 412, height: 900 });
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    const url = req.url();
    if (url.startsWith('https://api.github.com')) {
      req.respond(githubRespond(url, req.method(), req.postData()));
    } else {
      req.continue();
    }
  });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('response', (r) => { if (r.status() >= 400) console.log('    [сеть]', r.status(), r.url()); });
  page.errors = errors;
  return page;
}

const PASS = 'рыжий кот украл четыре сосиски';

async function connectAndUnlock(page, { creating }) {
  await page.waitForSelector('#cfg-owner');
  await page.type('#cfg-owner', 'tester');
  await page.type('#cfg-repo', 'notes');
  await page.type('#cfg-token', 'github_pat_test');
  await page.click('#btn-test');
  await page.waitForFunction(() => document.getElementById('storage-msg').classList.contains('ok'), { timeout: 15000 });
  await page.type('#pass1', PASS);
  if (creating) await page.type('#pass2', PASS);
  await page.click('#btn-unlock');
  await page.waitForFunction(() => document.getElementById('screen-list').classList.contains('active'), { timeout: 40000 });
}

// ——— устройство 1 ———
const ctx1 = await browser.createBrowserContext();
const page1 = await newPage(ctx1);
await page1.goto(`http://localhost:${PORT}/index.html`, { waitUntil: 'domcontentloaded' });

await connectAndUnlock(page1, { creating: true });
ok('устройство 1: хранилище создано и открыто', true);
ok('vault.json появился в репозитории', repoFiles.has('cryptonotes/vault.json'));

const vaultRaw = JSON.parse(Buffer.from(repoFiles.get('cryptonotes/vault.json').content, 'base64').toString());
ok('vault.json не содержит парольную фразу', !JSON.stringify(vaultRaw).includes('сосиски'));

// создаём две заметки
for (const [title, body] of [['Пароль от вайфая', 'секретное слово: барсук'], ['Список покупок', 'молоко\nхлеб']]) {
  await page1.click('#btn-new');
  await page1.waitForSelector('#screen-editor.active');
  await page1.type('#note-title', title);
  await page1.click('#note-body');
  await page1.type('#note-body', body);
  await page1.click('#btn-back');
  await page1.waitForSelector('#screen-list.active');
}
await page1.click('#btn-sync');
await page1.waitForFunction(() => /Готово|синхронизировано/.test(document.getElementById('sync-bar').textContent), { timeout: 20000 });

const noteFiles = [...repoFiles.keys()].filter((k) => k.startsWith('cryptonotes/notes/'));
ok('обе заметки уехали в репозиторий', noteFiles.length === 2, `файлов: ${noteFiles.length}`);

const allCiphertext = noteFiles.map((k) => Buffer.from(repoFiles.get(k).content, 'base64').toString()).join('');
ok('в репозитории нет открытого текста заметок', !allCiphertext.includes('барсук') && !allCiphertext.includes('Пароль от вайфая'));
ok('шифротекст выглядит как {v,iv,ct}', /"iv"/.test(allCiphertext) && /"ct"/.test(allCiphertext));

const listTitles = await page1.$$eval('.note-card h3', (n) => n.map((x) => x.textContent));
ok('список показывает обе заметки', listTitles.length === 2, listTitles.join(' | '));

// перезагрузка страницы не должна выбрасывать на экран ввода фразы
await page1.reload({ waitUntil: 'domcontentloaded' });
await page1.waitForFunction(() => document.getElementById('screen-list').classList.contains('active'), { timeout: 20000 })
  .catch(() => {});
ok('после перезагрузки хранилище остаётся открытым',
  await page1.$eval('#screen-list', (e) => e.classList.contains('active')));
await page1.waitForFunction(() => document.querySelectorAll('.note-card').length === 2, { timeout: 20000 });

// ——— устройство 2: чистый профиль, тот же репозиторий ———
const ctx2 = await browser.createBrowserContext();
const page2 = await newPage(ctx2);
await page2.goto(`http://localhost:${PORT}/index.html`, { waitUntil: 'domcontentloaded' });
await connectAndUnlock(page2, { creating: false });
await page2.waitForFunction(() => document.querySelectorAll('.note-card').length === 2, { timeout: 30000 });
const titles2 = await page2.$$eval('.note-card h3', (n) => n.map((x) => x.textContent).sort());
ok('устройство 2 получило и расшифровало обе заметки', titles2.join('|') === ['Пароль от вайфая', 'Список покупок'].sort().join('|'), titles2.join(' | '));

const body2 = await page2.$$eval('.note-card p', (n) => n.map((x) => x.textContent).join(' '));
ok('содержимое расшифровано верно', body2.includes('барсук'));

// неверная парольная фраза на третьем «устройстве»
const ctx3 = await browser.createBrowserContext();
const page3 = await newPage(ctx3);
await page3.goto(`http://localhost:${PORT}/index.html`, { waitUntil: 'domcontentloaded' });
await page3.waitForSelector('#cfg-owner');
await page3.type('#cfg-owner', 'tester');
await page3.type('#cfg-repo', 'notes');
await page3.type('#cfg-token', 'github_pat_test');
await page3.click('#btn-test');
await page3.waitForFunction(() => document.getElementById('storage-msg').classList.contains('ok'), { timeout: 15000 });
await page3.type('#pass1', 'совсем другая фраза целиком');
await page3.click('#btn-unlock');
await page3.waitForFunction(() => document.getElementById('pass-msg').classList.contains('error'), { timeout: 40000 });
const errText = await page3.$eval('#pass-msg', (e) => e.textContent);
ok('неверная фраза отвергнута с понятным текстом', /Неверная парольная фраза/.test(errText), errText);

// правка на устройстве 2 доезжает до устройства 1
await page2.click('.note-card');
await page2.waitForSelector('#screen-editor.active');
await page2.click('#note-body');
await page2.type('#note-body', '\nдобавлено со второго телефона');
await page2.click('#btn-back');
await page2.waitForSelector('#screen-list.active');
await page2.click('#btn-sync');
await page2.waitForFunction(() => /Готово|синхронизировано/.test(document.getElementById('sync-bar').textContent), { timeout: 20000 });

await page1.click('#btn-sync');
await page1.waitForFunction(() => /Готово|синхронизировано/.test(document.getElementById('sync-bar').textContent), { timeout: 20000 });
const merged = await page1.$$eval('.note-card p', (n) => n.map((x) => x.textContent).join(' '));
ok('правка со второго устройства приехала на первое', merged.includes('добавлено со второго телефона'));

// удаление распространяется
await page1.click('.note-card');
await page1.waitForSelector('#screen-editor.active');
page1.on('dialog', (d) => d.accept());
await page1.click('#btn-delete');
await page1.waitForSelector('#screen-list.active');
await page1.waitForFunction(() => /Готово|синхронизировано/.test(document.getElementById('sync-bar').textContent), { timeout: 20000 });
await page2.click('#btn-sync');
await page2.waitForFunction(() => document.querySelectorAll('.note-card').length === 1, { timeout: 20000 }).catch(() => {});
const left = await page2.$$eval('.note-card h3', (n) => n.length);
ok('удаление доехало до второго устройства', left === 1, `осталось карточек: ${left}`);

// ключ доступа и QR
await page1.click('#btn-settings');
await page1.waitForSelector('#screen-settings.active');
await page1.click('#btn-show-key');
await page1.waitForSelector('#key-box:not([hidden])');
const keyStr = await page1.$eval('#key-text', (e) => e.value);
ok('ключ доступа сформирован', keyStr.startsWith('cnk1:'), keyStr.slice(0, 24) + '…');
const qrOk = await page1.$eval('#qr-box', (e) => !!e.querySelector('svg'));
ok('QR-код отрисован', qrOk);
ok('ключ доступа не содержит парольную фразу', !Buffer.from(keyStr.slice(5).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString().includes('сосиски'));

// 404 на vault.json и notes/ при первом запуске — штатная проверка «а есть ли
// уже хранилище»; браузер печатает их в консоль, ошибкой приложения они не являются.
const pageErrors = [...page1.errors, ...page2.errors, ...page3.errors]
  .filter((e) => !/Failed to load resource: the server responded with a status of 404/.test(e));
ok('в консоли нет ошибок', pageErrors.length === 0, pageErrors.slice(0, 3).join(' // '));

await browser.close();
server.close();
console.log(fails ? `\n${fails} проверок провалено` : '\nвсе сквозные проверки пройдены');
process.exit(fails ? 1 : 0);
