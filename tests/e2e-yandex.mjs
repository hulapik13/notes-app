// Сквозной тест провайдера Яндекс.Диска: тот же сценарий с двумя «телефонами»,
// но вместо GitHub поднят поддельный Диск с его двухэтапной загрузкой
// (сначала ссылка, потом файл) и md5 вместо sha.

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const ROOT = new URL('..', import.meta.url).pathname;
const PORT = 8793;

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

// ——— поддельный Яндекс.Диск ———
const disk = new Map();  // путь -> строка содержимого
const dirs = new Set(['app:/']);
const md5 = (s) => createHash('md5').update(s).digest('hex');

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,PUT,DELETE,OPTIONS',
  'Access-Control-Allow-Headers': '*',
};
const json = (status, obj) => ({ status, contentType: 'application/json', headers: CORS, body: JSON.stringify(obj) });

function diskRespond(urlStr, method, bodyStr) {
  const u = new URL(urlStr);
  if (method === 'OPTIONS') return { status: 204, headers: CORS, body: '' };

  // отдача и приём содержимого по одноразовым ссылкам
  if (u.hostname === 'uploader.fake') {
    disk.set(u.searchParams.get('p'), bodyStr);
    return { status: 201, headers: CORS, body: '' };
  }
  if (u.hostname === 'downloader.fake') {
    const p = u.searchParams.get('p');
    if (!disk.has(p)) return json(404, { message: 'gone' });
    return { status: 200, contentType: 'application/json', headers: CORS, body: disk.get(p) };
  }

  const p = u.pathname;
  const target = u.searchParams.get('path');

  if (p === '/v1/disk/' || p === '/v1/disk') {
    return json(200, { total_space: 10737418240, used_space: 1073741824 });
  }
  if (p === '/v1/disk/resources/upload') {
    return json(200, { href: `https://uploader.fake/put?p=${encodeURIComponent(target)}`, method: 'PUT' });
  }
  if (p === '/v1/disk/resources/download') {
    if (!disk.has(target)) return json(404, { message: 'not found' });
    return json(200, { href: `https://downloader.fake/get?p=${encodeURIComponent(target)}` });
  }
  if (p === '/v1/disk/resources') {
    if (method === 'PUT') {
      if (dirs.has(target)) return json(409, { message: 'exists' });
      dirs.add(target);
      return json(201, { href: '' });
    }
    if (method === 'DELETE') {
      if (!disk.has(target)) return json(404, { message: 'not found' });
      disk.delete(target);
      return json(204, {});
    }
    if (method === 'GET') {
      if (disk.has(target)) {
        const content = disk.get(target);
        return json(200, { type: 'file', path: target, name: target.split('/').pop(), md5: md5(content) });
      }
      const prefix = target.endsWith('/') ? target : target + '/';
      const children = [...disk.keys()].filter((k) => k.startsWith(prefix));
      if (dirs.has(target) || children.length) {
        return json(200, {
          type: 'dir',
          path: target,
          _embedded: {
            total: children.length,
            items: children.map((k) => ({ type: 'file', name: k.split('/').pop(), md5: md5(disk.get(k)) })),
          },
        });
      }
      return json(404, { message: 'not found' });
    }
  }
  return json(404, { message: 'not found' });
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
    if (/cloud-api\.yandex\.net|uploader\.fake|downloader\.fake/.test(url)) {
      req.respond(diskRespond(url, req.method(), req.postData()));
    } else {
      req.continue();
    }
  });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.errors = errors;
  return page;
}

const PASS = 'рыжий кот украл четыре сосиски';

async function connectAndUnlock(page, { creating }) {
  await page.waitForSelector('#provider-select');
  await page.select('#provider-select', 'yandex');
  await page.waitForSelector('#cfg-token');
  await page.type('#cfg-token', 'y0_test_token');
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

ok('подключение к Диску и создание хранилища', disk.has('app:/cryptonotes/vault.json'));
ok('папка приложения создана по умолчанию (app:/)', [...dirs].includes('app:/cryptonotes'));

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

const noteFiles = [...disk.keys()].filter((k) => k.startsWith('app:/cryptonotes/notes/'));
ok('обе заметки лежат на Диске', noteFiles.length === 2, `файлов: ${noteFiles.length}`);
const ciphertext = noteFiles.map((k) => disk.get(k)).join('');
ok('на Диске нет открытого текста', !ciphertext.includes('барсук') && !ciphertext.includes('Пароль от вайфая'));

// ——— устройство 2 ———
const ctx2 = await browser.createBrowserContext();
const page2 = await newPage(ctx2);
await page2.goto(`http://localhost:${PORT}/index.html`, { waitUntil: 'domcontentloaded' });
await connectAndUnlock(page2, { creating: false });
await page2.waitForFunction(() => document.querySelectorAll('.note-card').length === 2, { timeout: 30000 });
const bodies = await page2.$$eval('.note-card p', (n) => n.map((x) => x.textContent).join(' '));
ok('второе устройство расшифровало заметки', bodies.includes('барсук'));

// встречная правка
await page2.click('.note-card');
await page2.waitForSelector('#screen-editor.active');
await page2.click('#note-body');
await page2.type('#note-body', '\nправка с Диска');
await page2.click('#btn-back');
await page2.waitForSelector('#screen-list.active');
await page2.click('#btn-sync');
await page2.waitForFunction(() => /Готово|синхронизировано/.test(document.getElementById('sync-bar').textContent), { timeout: 20000 });
await page1.click('#btn-sync');
await page1.waitForFunction(() => /Готово|синхронизировано/.test(document.getElementById('sync-bar').textContent), { timeout: 20000 });
const merged = await page1.$$eval('.note-card p', (n) => n.map((x) => x.textContent).join(' '));
ok('правка доехала до первого устройства', merged.includes('правка с Диска'));

// удаление
page1.on('dialog', (d) => d.accept());
await page1.click('.note-card');
await page1.waitForSelector('#screen-editor.active');
await page1.click('#btn-delete');
await page1.waitForSelector('#screen-list.active');
await page1.waitForFunction(() => /Готово|синхронизировано/.test(document.getElementById('sync-bar').textContent), { timeout: 20000 });
ok('файл удалён с Диска', [...disk.keys()].filter((k) => k.startsWith('app:/cryptonotes/notes/')).length === 1);

const pageErrors = [...page1.errors, ...page2.errors]
  // 404 (файла ещё нет) и 409 (папка уже создана) — штатные ответы Диска,
  // приложение их обрабатывает; браузер всё равно печатает их в консоль.
  .filter((e) => !/Failed to load resource: the server responded with a status of (404|409)/.test(e));
ok('в консоли нет ошибок', pageErrors.length === 0, pageErrors.slice(0, 3).join(' // '));

await browser.close();
server.close();
console.log(fails ? `\n${fails} проверок провалено` : '\nвсе проверки Яндекс.Диска пройдены');
process.exit(fails ? 1 : 0);
