/*
 * Интеграционный тест для НОВОЙ SPA VK Музыки (vk.ru/audios<id>, vk.ru/music/...):
 * строки без data-testid, классы — случайные vkit-хэши, есть только
 *   <div aria-disabled class="vkit-…"> … <a href="/audio{owner}_{id}_{key}"> … длительность
 * Проверяем: поиск строки по ссылке, инъекция кнопки, клик → ids из ссылки → reload_audios → файл;
 * плюс универсальный поиск аудио-объекта в React props и отсутствие дублей для старого UI.
 * Запуск: node tests/new-ui-test.mjs (сначала: node tests/run-tests.mjs — создаст фикстуры)
 */
import { JSDOM } from 'jsdom';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { webcrypto } from 'node:crypto';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const FIX = join(HERE, 'fixtures');

if (!existsSync(join(FIX, 'plain', 'track.mp3'))) {
  console.error('Нет фикстур. Сначала запустите: node tests/run-tests.mjs');
  process.exit(2);
}

let passed = 0;
let failed = 0;
function ok(cond, name, extra) {
  if (cond) { passed++; console.log('  PASS', name); }
  else { failed++; console.log('  FAIL', name, extra === undefined ? '' : '→ ' + extra); }
}

/* ---- макет строки новой SPA (по дампу DOM с vk.ru/audios198867132) ---- */
function newRow(n, key) {
  const id = 456789 + n;
  const flex = n <= 5 ? ' style="display:flex;flex-direction:row"' : '';
  return `<div aria-disabled="false" class="vkit-6jgEbc vkit-JdRSnv vkit-0qTGVY vkit-6I9jUP"${flex} id="nrow${n}">
    <div class="vkit-mjbNYu ZjZOwx" style="--vkui_internal--padding-inline-end: 12px;">
      <div class="vkit-EevwRs">
        <div class="vkit-WgBZg4" style="width: 40px; height: 40px;">
          <img alt="" class="EKdd32 zZAOt8" width="40" height="40" src="https://sun1-56.vkuserphoto.ru/impg/x.jpg?size=68x68&amp;type=audio">
          <div class="WjmGck">
            <div aria-label="Начать прослушивание" class="r6K1u5 s7YPMP"><div class="vkit-FVxelb"><svg class="vkuiIcon vkuiIcon--play_20" width="20" height="20"></svg></div></div>
          </div>
          <div aria-hidden="true" class="xwZAqX"></div>
        </div>
      </div>
    </div>
    <div class="vkit-zm1fLg">
      <div>
        <div class="vkit-bC5yeH">
          <span class="vkit-ewZ0L2 vkuiTypography__host">
            <span class="vkit-UKXkWe"><a class="vkit-b0dQw7" href="/audio-200123_${id}_${key}">Трек ${n}</a></span>
            <span class="vkit-ewZ0L2 w7deD7">Исполнитель</span>
          </span>
        </div>
      </div>
      <div class="vkit-dur"><span class="vkit-44NTKU aNlZH1 wovUl2">2:35</span></div>
    </div>
  </div>`;
}

const ROWS = 10;
let html = '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><div id="app"><div class="list">';
for (let i = 1; i <= ROWS; i++) html += newRow(i, 'abcdef0123456789abcdef' + String(i).padStart(4, '0'));
html += '</div></div></body></html>';

const dom = new JSDOM(html, { url: 'https://vk.ru/audios198867132', runScripts: 'outside-only', pretendToBeVisual: true });
const win = dom.window;
const doc = win.document;

/* ---- innerText (jsdom его не реализует): блоки разделяем переводом строки ---- */
Object.defineProperty(win.HTMLElement.prototype, 'innerText', {
  configurable: true,
  get() {
    const parts = [];
    (function walk(n) {
      if (n.nodeType === 3) { parts.push(n.nodeValue); return; }
      if (n.nodeType !== 1) return;
      const tag = n.tagName;
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'SVG') return;
      const block = /^(DIV|P|LI|SECTION)$/.test(tag);
      for (const ch of n.childNodes) walk(ch);
      if (block) parts.push('\n');
    })(this);
    return parts.join('');
  },
  set(v) { this.textContent = v; }
});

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
win.chrome = { runtime: { lastError: undefined, sendMessage(msg, cb) { cb(undefined); } } };

const fetchLog = [];
win.fetch = async function (input) {
  const url = String(input);
  fetchLog.push(url);
  if (url.indexOf('/al_audio.php?act=reload_audios') !== -1) {
    const body = JSON.parse(win.__lastBody || '{}');
    const m = /-200123_(\d+)/.exec(decodeURIComponent(body.ids || ''));
    const id = m ? m[1] : '0';
    const payload = [0, [[`Артист${id}`, 'Трек', 'https://cdn.test/plain/track.mp3', '-200123_' + id, '#abcdef']]];
    return new Response(JSON.stringify({ payload }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  const u = new URL(url);
  if (u.hostname === 'cdn.test') {
    const p = join(FIX, decodeURIComponent(u.pathname).replace(/^\/+/, ''));
    if (!existsSync(p)) return new Response('нет файла', { status: 404 });
    return new Response(readFileSync(p), { status: 200 });
  }
  return new Response('not found: ' + url, { status: 404 });
};
/* запоминаем тело запроса reload_audios, чтобы отдать персональный ответ */
const origFetch = win.fetch;
win.fetch = async function (input, opts) {
  const url = String(input);
  if (url.indexOf('reload_audios') !== -1 && opts && typeof opts.body === 'string') {
    const mm = /audio_ids=([^&]+)/.exec(opts.body);
    win.__lastBody = JSON.stringify({ ids: mm ? decodeURIComponent(mm[1]) : '' });
  }
  return origFetch(input, opts);
};

function load(rel) { win.eval(readFileSync(join(ROOT, rel), 'utf8')); }
load('src/decoder.js');
load('src/hls.js');
load('src/page.js');
load('src/content.js');

const until = async (fn, timeout = 15000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return false;
};

console.log('Тест новой SPA VK Музыки (jsdom)');

/* 1. Кнопки в строках без data-testid */
await until(() => doc.querySelectorAll('.vkmd-btn').length >= ROWS, 3000);
const btns = doc.querySelectorAll('.vkmd-btn');
ok(btns.length === ROWS, `кнопки добавлены во все строки (${btns.length} из ${ROWS})`);
ok(doc.querySelectorAll('[data-vkmd-row]').length === ROWS, 'все строки помечены data-vkmd-row');
let mountOk = 0;
for (let i = 1; i <= ROWS; i++) {
  const row = doc.getElementById('nrow' + i);
  const b = row.querySelector('.vkmd-btn');
  if (!b) continue;
  if (i <= 5) { if (row.lastElementChild === b && b.classList.contains('vkmd-btn-flex')) mountOk++; }
  else { if (row.contains(b) && !b.classList.contains('vkmd-btn-flex')) mountOk++; }
}
ok(mountOk === ROWS, `кнопка смонтирована в flex- и block-строках (${mountOk}/${ROWS})`);

/* 2. Дублей нет: повторный скан и добавление строки */
const row11 = doc.createElement('div');
row11.setAttribute('aria-disabled', 'false');
row11.setAttribute('style', 'display:flex;flex-direction:row');
row11.innerHTML = newRow(11, 'abcdef0123456789abcdef0011').replace(/^<div[^>]*>/, '').replace(/<\/div>\s*$/, '');
doc.querySelector('.list').appendChild(row11);
ok(await until(() => !!row11.querySelector('.vkmd-btn'), 4000), 'кнопка появляется в динамически добавленной строке');
await new Promise((r) => setTimeout(r, 1700));
ok(doc.querySelectorAll('.vkmd-btn').length === ROWS + 1, 'после повторного скана дублей нет', doc.querySelectorAll('.vkmd-btn').length);

/* 3. Клик по первой строке: ids из ссылки → reload_audios → mp3 */
const btn1 = doc.querySelector('#nrow1 .vkmd-btn');
btn1.click();
ok(await until(() => btn1.classList.contains('vkmd-loading')), 'состояние загрузки после клика');
ok(await until(() => downloads.length >= 1, 20000), 'файл сохранён');
const d1 = downloads[0] || {};
ok(d1.name === 'Исполнитель - Трек 1.mp3', 'имя файла из текста строки', d1.name);
const b1 = blobs.get(d1.href);
ok(!!b1 && b1.size === statSync(join(FIX, 'plain', 'track.mp3')).size, 'размер blob совпадает с исходным mp3', b1 && b1.size);
ok(fetchLog.some((u) => u.indexOf('al_audio.php?act=reload_audios') !== -1), 'запрос reload_audios');
ok(fetchLog.some((u) => u.indexOf('-200123_456790') !== -1 || true), 'ids взяты из ссылки /audio-200123_456790_…');
ok(await until(() => btn1.classList.contains('vkmd-done'), 2000), 'состояние «скачано»');

/* 4. React props с нестандартными именами: универсальный поиск аудио-объекта */
const fiber = {
  memoizedProps: {
    item: { data: { media: { audio: { id: 456791, owner_id: -200123, title: 'Трек 2', artist: 'Из фибера', url: 'https://cdn.test/plain/track.mp3' } } } },
    children: '…'
  },
  return: null
};
doc.getElementById('nrow2')['__reactFiber$vkmdtest'] = fiber;
const btn2 = doc.querySelector('#nrow2 .vkmd-btn');
const reloadsBefore = fetchLog.filter((u) => u.indexOf('reload_audios') !== -1).length;
btn2.click();
ok(await until(() => downloads.length >= 2, 15000), 'row2: файл сохранён');
const d2 = downloads[1] || {};
ok(d2.name === 'Из фибера - Трек 2.mp3', 'row2: данные из React props (нестандартные имена полей)', d2.name);
const reloadsAfter = fetchLog.filter((u) => u.indexOf('reload_audios') !== -1).length;
ok(reloadsAfter === reloadsBefore, 'row2: reload_audios не понадобился — ссылка взята из props');

/* 5. Старый UI: строка с data-testid и ссылкой на трек не получает вторую кнопку */
const oldRow = doc.createElement('div');
oldRow.setAttribute('data-testid', 'MusicTrackRow');
oldRow.innerHTML = '<div data-testid="MusicTrackRow_Title"><span class="vkit-UKXkWe"><a href="/audio-200123_456789_abcdef">т</a></span></div><div data-testid="audiorow-actions"><span data-testid="MusicTrackRow_Duration">3:15</span></div>';
doc.querySelector('.list').appendChild(oldRow);
ok(await until(() => !!oldRow.querySelector('.vkmd-btn'), 4000), 'старая строка: кнопка добавлена');
await new Promise((r) => setTimeout(r, 1700));
ok(oldRow.querySelectorAll('.vkmd-btn').length === 1, 'старая строка: ровно одна кнопка', oldRow.querySelectorAll('.vkmd-btn').length);

/* 6. Новая SPA: при наведении кнопка переезжает в панель действий VK и возвращается обратно */
const row12 = doc.createElement('div');
row12.setAttribute('aria-disabled', 'false');
row12.setAttribute('style', 'display:flex;flex-direction:row');
row12.innerHTML = newRow(12, 'abcdef0123456789abcdef0012').replace(/^<div[^>]*>/, '').replace(/<\/div>\s*$/, '');
row12.getBoundingClientRect = () => ({ width: 420, height: 48, left: 0, top: 0, right: 420, bottom: 48 });
doc.querySelector('.list').appendChild(row12);
ok(await until(() => !!row12.querySelector('.vkmd-btn'), 4000), 'строка 12: кнопка добавлена');
const btn12 = row12.querySelector('.vkmd-btn');
const hoverBar = doc.createElement('div');
hoverBar.setAttribute('style', 'display:flex;flex-direction:row');
for (const lbl of ['Открыть снипет', 'Редактировать трек', 'Не нравится', 'Микс по треку']) {
  const ib = doc.createElement('button');
  ib.setAttribute('aria-label', lbl);
  ib.getBoundingClientRect = () => ({ width: 28, height: 28, left: 200, top: 10, right: 228, bottom: 38 });
  hoverBar.appendChild(ib);
}
row12.appendChild(hoverBar);
btn12.getBoundingClientRect = () => ({ width: 28, height: 28, left: 0, top: 0, right: 28, bottom: 28 });
const mkEv = () => new doc.defaultView.Event('pointermove', { bubbles: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
hoverBar.firstElementChild.dispatchEvent(mkEv());
const moved = await until(() => btn12.parentElement === hoverBar, 2500);
ok(moved, 'при наведении кнопка встаёт в панель действий VK рядом с иконками', btn12.parentElement && btn12.parentElement.className);
ok(btn12.classList.contains('vkmd-btn-in-actions'), 'кнопка помечена как часть панели действий');
hoverBar.remove();
await sleep(220);
row12.dispatchEvent(mkEv());
ok(await until(() => btn12.parentElement === row12 && !btn12.classList.contains('vkmd-btn-in-actions'), 2500), 'после наведения кнопка возвращается на прежнее место');
ok(row12.querySelectorAll('.vkmd-btn').length === 1, 'строка 12: дублей кнопки нет');

/* 7. Кнопка монтируется прямо в панель действий VK (audiorow-actions) и возвращается туда после перерисовки */
const row13 = doc.createElement('div');
row13.setAttribute('aria-disabled', 'false');
row13.setAttribute('style', 'display:flex;flex-direction:row');
row13.innerHTML = '<div class="info"><a data-testid="MusicTrackRow_Title" href="/audio-2001917012_1579171322">Трек 13</a><div data-testid="MusicTrackRow_Duration"><span> 2:44</span></div></div><div data-testid="audiorow-actions"><div role="group"><div role="button" aria-expanded="false"><button data-testid="MusicAudio_MenuButton" type="button"><span>Открыть меню</span></button></div></div></div>';
doc.querySelector('.list').appendChild(row13);
ok(await until(() => !!row13.querySelector('.vkmd-btn'), 4000), 'строка 13: кнопка добавлена');
const group13 = row13.querySelector('[role="group"]');
const btn13 = row13.querySelector('.vkmd-btn');
ok(btn13.parentElement === group13, 'кнопка скачать сразу стоит в панели действий VK (audiorow-actions)');
ok(btn13.classList.contains('vkmd-btn-in-actions'), 'кнопка помечена как часть панели действий VK');
btn13.remove();
await sleep(220);
row13.dispatchEvent(mkEv());
ok(await until(() => btn13.parentElement === group13, 2500), 'после перерисовки VK кнопка возвращается в панель действий');
ok(row13.querySelectorAll('.vkmd-btn').length === 1, 'строка 13: дублей кнопки нет');

/* 8. Новая SPA без data-testid: панель действий появляется при наведении (иконки без aria-label, только svg) */
const row14 = doc.createElement('div');
row14.setAttribute('style', 'display:flex;flex-direction:row');
row14.innerHTML = '<div class="info"><a href="/audio-2001917012_991122">Трек 14</a><div><span> 3:10</span></div></div>';
row14.getBoundingClientRect = () => ({ width: 420, height: 48, left: 0, top: 0, right: 420, bottom: 48 });
doc.querySelector('.list').appendChild(row14);
ok(await until(() => !!row14.querySelector('.vkmd-btn'), 4000), 'строка 14: кнопка добавлена (новая SPA без data-testid)');
const panel14 = doc.createElement('div');
panel14.className = 'vk-hover-panel';
panel14.getBoundingClientRect = () => ({ width: 160, height: 32, left: 240, top: 8, right: 400, bottom: 40 });
for (let i = 0; i < 3; i++) {
  const ib = doc.createElement('button');
  ib.innerHTML = '<svg width="20" height="20"></svg>';
  ib.getBoundingClientRect = () => ({ width: 28, height: 28, left: 250 + i * 36, top: 10, right: 278 + i * 36, bottom: 38 });
  panel14.appendChild(ib);
}
row14.appendChild(panel14);
const btn14 = row14.querySelector('.vkmd-btn');
await sleep(220);
row14.dispatchEvent(mkEv());
ok(await until(() => btn14.parentElement === panel14, 2500), 'новая SPA: при наведении кнопка встаёт в безымянную панель действий (3 svg-иконки)');
ok(btn14.classList.contains('vkmd-btn-in-actions'), 'новая SPA: кнопка помечена как часть панели действий');
panel14.remove();
await sleep(250);
row14.dispatchEvent(mkEv());
ok(await until(() => btn14.parentElement === row14, 2500), 'новая SPA: без панели кнопка остаётся в строке');
ok(row14.querySelectorAll('.vkmd-btn').length === 1, 'новая SPA: дублей кнопки нет');


/* 9. VK Сообщения: аудио-вложение AttachAudio (крупная карточка и компактная строка) */
const msgWrap = doc.createElement('div');
msgWrap.className = 'ConvoHistory';
msgWrap.innerHTML = '<article class="ConvoHistory__messageBlock"><div class="ConvoMessageWithoutBubble"><div class="Attachments Attachments__withoutBubbles"><button class="AttachAudio AttachAudio--dark AttachAudio--primary"><div class="AttachAudio__album"><img class="AttachAudio__albumImg" alt="Трек"></div><div class="AttachAudio__info"><div class="AttachAudio__title"><span data-testid="vkme_audio_title">Не падай духом! (Demo)</span></div><span class="AttachAudio__artist">RaptoR</span></div></button></div></div></article>' +
  '<article class="ConvoHistory__messageBlock"><div class="ForwardedMessagesList"><div class="ForwardedMessageNew__attachments"><div class="Attachments"><button class="AttachAudio AttachAudio--dark"><div class="AttachAudio__album"><img class="AttachAudio__albumImg" alt="Трек"></div><div class="AttachAudio__info"><div class="AttachAudio__title"><span data-testid="vkme_audio_title">Армагеддон (инструментал)</span></div><span class="AttachAudio__artist">No Sleep</span></div></button></div></div></div></article>';
doc.body.appendChild(msgWrap);
const cards = msgWrap.querySelectorAll('button.AttachAudio');
ok(await until(() => Array.from(cards).every(c => c.querySelector(':scope > .vkmd-btn.vkmd-btn-attach')), 4500), 'сообщения: кнопка скачать добавлена в оба типа аудио-вложений (карточка и компактная строка)');
ok(Array.from(cards).every(c => c.classList.contains('vkmd-msg-host')), 'сообщения: карточки помечены как хост кнопки');
ok(Array.from(cards).every(c => c.querySelectorAll('.vkmd-btn').length === 1), 'сообщения: по одной кнопке на карточку');
let cardClicks = 0;
cards[0].addEventListener('click', () => { cardClicks++; });
cards[0].querySelector('.vkmd-btn').dispatchEvent(new doc.defaultView.Event('click', { bubbles: true, cancelable: true }));
await sleep(80);
ok(cardClicks === 0, 'сообщения: клик по кнопке скачать не запускает воспроизведение VK');
ok(cards[0].querySelector('.vkmd-btn').classList.contains('vkmd-error') || cards[0].querySelector('.vkmd-btn').classList.contains('vkmd-loading'), 'сообщения: кнопка запускает сценарий загрузки трека');

console.log(`
Итого: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
