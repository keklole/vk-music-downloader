/*
 * Интеграционный тест связки page.js ↔ content.js в jsdom:
 * строка трека с React-fiber → кнопка → клик → ссылка → HLS-пайплайн → сохранение файла.
 * Запуск: node tests/dom-test.mjs (сначала должны быть созданы фикстуры: node tests/run-tests.mjs)
 */
import { JSDOM } from 'jsdom';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { webcrypto } from 'node:crypto';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const FIX = join(HERE, 'fixtures');

if (!existsSync(join(FIX, 'ts', 'index.m3u8')) || !existsSync(join(FIX, 'plain', 'track.mp3'))) {
  console.error('Нет фикстур. Сначала запустите: node tests/run-tests.mjs');
  process.exit(2);
}

let passed = 0;
let failed = 0;
function ok(cond, name, extra) {
  if (cond) { passed++; console.log('  PASS', name); }
  else { failed++; console.log('  FAIL', name, extra === undefined ? '' : '→ ' + extra); }
}

/* ---- VK-энкодер (обратные операции) для получения зашифрованной ссылки ---- */
const ALPHA = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMN0PQRSTUVWXYZO123456789+/=';
function b64Encode(str) {
  let out = '';
  for (let i = 0; i < str.length; i += 3) {
    const b1 = str.charCodeAt(i);
    const b2 = i + 1 < str.length ? str.charCodeAt(i + 1) : NaN;
    const b3 = i + 2 < str.length ? str.charCodeAt(i + 2) : NaN;
    out += ALPHA.charAt(b1 >> 2);
    out += ALPHA.charAt(((b1 & 3) << 4) | (isNaN(b2) ? 0 : b2 >> 4));
    if (!isNaN(b2)) out += ALPHA.charAt(((b2 & 15) << 2) | (isNaN(b3) ? 0 : b3 >> 6));
    if (!isNaN(b3)) out += ALPHA.charAt(b3 & 63);
  }
  return out;
}
function permute(len, seed) {
  const arr = [];
  let s = len;
  seed = Math.abs(seed);
  while (s--) { seed = ((len * (s + 1)) ^ (seed + s)) % len; arr[s] = seed; }
  return arr;
}
const invS = (t, seed) => {
  if (!t.length) return t;
  const perm = permute(t.length, seed);
  const arr = t.split('');
  for (let a = t.length - 1; a > 0; a--) arr[a] = arr.splice(perm[t.length - 1 - a], 1, arr[a])[0];
  return arr.join('');
};
const invR = (t, shift) => {
  const chars = t.split('');
  const full = ALPHA + ALPHA;
  shift = (+shift || 0) % full.length;
  for (let i = chars.length; i--;) {
    const idx = full.indexOf(chars[i]);
    if (~idx) chars[i] = full.charAt((idx + shift) % full.length);
  }
  return chars.join('');
};
const inverses = {
  v: (t) => t.split('').reverse().join(''),
  r: invR, s: invS,
  i: (t, seed, uid) => invS(t, seed ^ (uid | 0)),
  x: (t, c) => { const k = String(c).charCodeAt(0); let o = ''; for (let i = 0; i < t.length; i++) o += String.fromCharCode(t.charCodeAt(i) ^ k); return o; }
};
function encodeUrl(plain, uid, ops) {
  let data = plain;
  for (const op of ops) data = inverses[op[0]](data, ...op.slice(1), uid);
  return 'https://vk.com/audio_api_unavailable?extra=' + b64Encode(data) + '#' + b64Encode(ops.map((op) => op.join('\v')).join('\t'));
}

/* ---- HTML-макет страницы VK ---- */
const html = `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>
  <div id="music">
    <div data-testid="MusicTrackRow" id="row1">
      <a href="/audio?section=all">обложка</a>
      <div data-testid="MusicTrack_Title">Исполнитель</div>
      <div data-testid="MusicTrack_Authors">Трек</div>
      <div class="right">
        <div data-testid="audiorow-actions">
          <span data-testid="MusicTrack_Duration">3:15</span>
        </div>
      </div>
    </div>
    <div data-testid="MusicTrackCell" id="row2">
      <a href="/audio-200123_456789_abcdef">ссылка</a>
      <div data-testid="MusicTrack_Title">Второй</div>
      <div data-testid="MusicTrack_Authors">Артист</div>
      <div data-testid="audiorow-actions"></div>
    </div>
  </div>
</body></html>`;

const dom = new JSDOM(html, { url: 'https://vk.com/audio', runScripts: 'outside-only', pretendToBeVisual: true });
const win = dom.window;

/* ---- окружение браузера, которого нет в jsdom ---- */
win.TextDecoder = TextDecoder;
Object.defineProperty(win, 'crypto', { value: webcrypto, configurable: true });
win.vk = { id: 555 };

const blobs = new Map();
let blobSeq = 0;
win.URL.createObjectURL = (blob) => { const u = 'blob:vkmd/' + (++blobSeq); blobs.set(u, blob); return u; };
win.URL.revokeObjectURL = () => {};

const downloads = [];
win.HTMLAnchorElement.prototype.click = function () {
  if (this.download) downloads.push({ name: this.download, href: this.getAttribute('href') });
};

win.chrome = {
  runtime: {
    lastError: undefined,
    sendMessage(msg, cb) { cb(undefined); } // фон не используется: прямой fetch работает
  }
};

const fetchLog = [];
win.fetch = async function (input, opts) {
  const url = String(input);
  fetchLog.push(url);
  if (url.indexOf('/al_audio.php?act=reload_audios') !== -1) {
    const payload = [0, [['Артист', 'Второй', 'https://cdn.test/plain/track.mp3', '200123_456789', '#abcdef']]];
    return new Response(JSON.stringify({ payload }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  const u = new URL(url);
  if (u.hostname === 'cdn.test') {
    const p = join(FIX, decodeURIComponent(u.pathname).replace(/^\/+/, ''));
    if (!existsSync(p)) return new Response('нет файла ' + p, { status: 404 });
    return new Response(readFileSync(p), { status: 200 });
  }
  return new Response('not found: ' + url, { status: 404 });
};

/* ---- загрузка скриптов в порядке manifest ---- */
function load(rel) { win.eval(readFileSync(join(ROOT, rel), 'utf8')); }
load('src/decoder.js');
load('src/hls.js');
load('src/page.js');   // MAIN world (в jsdom делим окно с content)

/* ---- данные трека в React-fiber ---- */
const encrypted = encodeUrl('https://cdn.test/ts/index.m3u8', 555, [['v'], ['r', '5'], ['i', '3'], ['x', 'W']]);
const fiberNode = {
  memoizedProps: { className: 'right', children: '…' },
  return: {
    memoizedProps: { track: { entity: { apiAudio: { id: 456, owner_id: -200, access_key: 'abcdef', artist: 'Исполнитель', title: 'Трек', duration: 195, url: encrypted } } } },
    return: null
  }
};
win.document.getElementById('row1')['__reactFiber$vkmdtest'] = fiberNode;

load('src/content.js');

const doc = win.document;
const until = async (fn, timeout = 15000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return false;
};

console.log('Интеграционный тест (jsdom)');

/* 1. Инъекция кнопок */
const btns = doc.querySelectorAll('.vkmd-btn');
ok(btns.length === 2, `кнопки добавлены в обе строки (${btns.length})`);
const btn1 = doc.querySelector('#row1 .vkmd-btn');
const btn2 = doc.querySelector('#row2 .vkmd-btn');
ok(!!btn1 && btn1.parentElement === doc.querySelector('#row1 [data-testid="audiorow-actions"]'), 'row1: кнопка внутри audiorow-actions (после длительности)');
ok(!!btn2 && btn2.parentElement === doc.querySelector('#row2 [data-testid="audiorow-actions"]'), 'row2: кнопка внутри audiorow-actions');
ok(btn1 && btn1.getAttribute('aria-label') === 'Скачать трек', 'aria-label кнопки');

/* 2. Динамическая строка (MutationObserver) */
const row3 = doc.createElement('div');
row3.setAttribute('data-testid', 'MusicTrackRow');
row3.innerHTML = '<div data-testid="MusicTrack_Title">Дин</div><div data-testid="MusicTrack_Authors">Амика</div><div data-testid="audiorow-actions"></div>';
doc.getElementById('music').appendChild(row3);
ok(await until(() => !!row3.querySelector('.vkmd-btn'), 3000), 'кнопка появляется в динамически добавленной строке');

/* 3. Клик по row1: зашифрованная ссылка → HLS (MP3 в TS) → файл */
btn1.click();
ok(await until(() => btn1.classList.contains('vkmd-loading')), 'row1: состояние загрузки после клика');
ok(await until(() => downloads.length >= 1, 20000), 'row1: файл сохранён (anchor.click)');
const d1 = downloads[0] || {};
ok(d1.name === 'Исполнитель - Трек.mp3', 'row1: имя файла', d1.name);
const b1 = blobs.get(d1.href);
ok(!!b1 && b1.size > 100000, 'row1: размер blob > 100 КБ', b1 && b1.size);
ok(b1 && b1.size === 208561, 'row1: размер совпадает с эталонным mp3 из TS (208561)', b1 && b1.size);
ok(await until(() => btn1.classList.contains('vkmd-done'), 2000), 'row1: состояние «скачано»');
ok(!!fetchLog.find((u) => u.indexOf('/ts/index.m3u8') !== -1), 'row1: ссылка VK была расшифрована в URL потока');
ok(doc.querySelector('.vkmd-toast') && /Сохранено/.test(doc.querySelector('.vkmd-toast').textContent), 'row1: тост «Сохранено»');

/* 4. Клик по row2: нет apiAudio.url → reload_audios → прямой mp3 */
btn2.click();
ok(await until(() => downloads.length >= 2, 15000), 'row2: файл сохранён (fallback через reload_audios)');
const d2 = downloads[1] || {};
ok(d2.name === 'Артист - Второй.mp3', 'row2: имя файла', d2.name);
const b2 = blobs.get(d2.href);
ok(b2 && b2.size === statSync(join(FIX, 'plain', 'track.mp3')).size, 'row2: размер совпадает с исходным mp3', b2 && b2.size);
ok(fetchLog.some((u) => u.indexOf('al_audio.php?act=reload_audios') !== -1), 'row2: запрос reload_audios с audio_ids');
ok(await until(() => btn2.classList.contains('vkmd-done'), 2000), 'row2: состояние «скачано»');

/* 5. Ошибка: трек без данных */
const row4 = doc.createElement('div');
row4.setAttribute('data-testid', 'MusicTrackRow');
row4.innerHTML = '<div data-testid="audiorow-actions"></div>';
doc.getElementById('music').appendChild(row4);
ok(await until(() => !!row4.querySelector('.vkmd-btn'), 3000), 'row4: кнопка добавлена');
row4.querySelector('.vkmd-btn').click();
ok(await until(() => row4.querySelector('.vkmd-btn.vkmd-error'), 5000), 'row4: ошибка отображается на кнопке');
ok(await until(() => { const t = doc.querySelector('.vkmd-toast'); return t && /Не скачалось/.test(t.textContent); }, 2000), 'row4: тост с ошибкой');

console.log(`\nИтого: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
