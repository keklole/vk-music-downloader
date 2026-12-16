/*
 * Проверка расширения «как установленного» в настоящем браузере (Edge, headless):
 * загружает unpacked-расширение, открывает vk.ru/audio, ждёт кнопки, кликает,
 * ждёт скачанный файл в папке загрузок. Запуск: node tests/real-browser-test.mjs
 */
import { spawn } from 'node:child_process';
import { existsSync, rmSync, readdirSync, statSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url)).replace(/[\\/]+$/, '');
const EDGE = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  process.env.EDGE_PATH || ''
].find((p) => p && existsSync(p));
const PROFILE = join(tmpdir(), 'vkmd-edge-profile');
const DL = join(PROFILE, 'downloads');
const PORT = 9333;

if (!EDGE) { console.error('Edge не найден (задайте EDGE_PATH)'); process.exit(2); }
rmSync(PROFILE, { recursive: true, force: true });
mkdirSync(DL, { recursive: true });

const child = spawn(EDGE, [
  '--headless=new',
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${PROFILE}`,
  `--load-extension=${ROOT}`,
  `--disable-extensions-except=${ROOT}`,
  '--no-first-run', '--no-default-browser-check', '--disable-sync',
  '--window-size=1280,900',
  'about:blank'
], { stdio: 'ignore' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getTargets() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json/list`);
      const list = await r.json();
      const page = list.find((t) => t.type === 'page');
      if (page) return list;
    } catch (e) { /* ещё не поднялся */ }
    await sleep(500);
  }
  throw new Error('CDP не поднялся');
}

let passed = 0, failed = 0;
function ok(cond, name, extra) {
  if (cond) { passed++; console.log('  PASS', name); }
  else { failed++; console.log('  FAIL', name, extra === undefined ? '' : '→ ' + extra); }
}

let target;
let ws;
let seq = 0;
const waits = new Map();

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    waits.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression) {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 300));
  return r.result && r.result.value;
}
async function until(fn, timeout, step = 500) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const v = await fn();
    if (v) return v;
    await sleep(step);
  }
  return null;
}

try {
  const targets = await getTargets();
  target = targets.find((t) => t.type === 'page');
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && waits.has(m.id)) {
      const w = waits.get(m.id);
      waits.delete(m.id);
      if (m.error) w.reject(new Error(m.error.message)); else w.resolve(m.result);
    }
  };

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: DL, eventsEnabled: true });
  await send('Page.navigate', { url: 'https://vk.ru/audio' });

  console.log('Настоящий Edge с установленным unpacked-расширением');

  const rows = await until(async () => {
    try { return await evaluate("document.querySelectorAll('[data-testid=\"MusicTrackRow\"]').length"); } catch (e) { return 0; }
  }, 30000);
  ok(rows > 0, `страница VK: строк треков ${rows}`);

  const btns = await until(async () => {
    try { return await evaluate("document.querySelectorAll('.vkmd-btn').length"); } catch (e) { return 0; }
  }, 15000);
  ok(btns > 0 && btns === rows, `кнопки расширения вставлены во все строки (${btns}/${rows})`);

  // наведение на строку: VK показывает панель действий — кнопка должна встать в неё
  const rr = JSON.parse(await evaluate(`(() => { const r = document.querySelector('[data-testid="MusicTrackRow"]'); const b = r.getBoundingClientRect(); return JSON.stringify({ x: Math.round(b.left + 120), y: Math.round(b.top + b.height / 2) }); })()`));
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rr.x, y: rr.y });
  const inActions = await until(async () => {
    const n = await evaluate("(() => { const all = document.querySelectorAll('.vkmd-btn'); let n = 0; all.forEach(b => { if (b.closest('[data-testid=\"audiorow-actions\"]')) n++; }); return n; })()");
    return n > 0 ? n : null;
  }, 8000, 300);
  const barPresent = await evaluate("document.querySelectorAll('[data-testid=\"audiorow-actions\"]').length");
  ok(inActions > 0, `при наведении кнопка скачать стоит в панели действий VK (audiorow-actions): ${inActions} из ${btns}, панелей ${barPresent}`);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 4, y: 4 });
  await sleep(600);
  const stillBtns = await until(async () => {
    const n = await evaluate("document.querySelectorAll('.vkmd-btn').length");
    return n > 0 ? n : null;
  }, 5000, 300);
  ok(stillBtns > 0, `после ухода курсора кнопки на месте (${stillBtns})`);

  const styled = await evaluate("(() => { const b = document.querySelector('.vkmd-btn'); if (!b) return null; const cs = getComputedStyle(b); return JSON.stringify({w: cs.width, h: cs.height, inlineFlex: cs.display}); })()");
  ok(styled && /28px/.test(styled), 'CSS расширения применён (28×28)', styled);

  const name = await evaluate("(() => { const r = document.querySelector('[data-testid=\"MusicTrackRow\"]'); const t = r.querySelector('[data-testid=\"MusicTrackRow_Title\"]'); const a = r.querySelector('[data-testid=\"MusicTrackRow_Authors\"]'); return (a ? a.innerText.trim() : '') + ' - ' + (t ? t.innerText.trim() : ''); })()");
  console.log('     первый трек:', name);

  await evaluate("document.querySelector('.vkmd-btn').click(); 'clicked'");

  const done = await until(async () => {
    try {
      return await evaluate("(() => { const b = document.querySelector('.vkmd-btn'); if (!b.classList.contains('vkmd-done') && !b.classList.contains('vkmd-error')) return null; return JSON.stringify({done: b.classList.contains('vkmd-done'), error: b.classList.contains('vkmd-error'), title: b.title}); })()");
    } catch (e) { return null; }
  }, 30000);
  const st = JSON.parse(done || 'null') || {};
  ok(st.done === true, 'кнопка перешла в состояние «скачано»', done);

  const files = await until(() => {
    try {
      const f = readdirSync(DL).filter((n) => !n.endsWith('.crdownload'));
      const full = f.map((n) => ({ n, size: statSync(join(DL, n)).size })).filter((x) => x.size > 100000);
      return full.length ? full : null;
    } catch (e) { return null; }
  }, 15000);
  ok(!!files && files.length > 0, 'файл реально сохранён в папку загрузок', files && JSON.stringify(files));
  if (files && files[0]) {
    console.log('     файл:', files[0].n, files[0].size, 'байт');
    ok(/\.mp3$/i.test(files[0].n), 'расширение файла .mp3', files[0].n);
    ok(files[0].size > 500000, 'размер похож на полноценный трек', files[0].size);
    const head = await import('node:fs').then((fs) => fs.readFileSync(join(DL, files[0].n)).subarray(0, 3));
    ok(head[0] === 0x49 && head[1] === 0x44 && head[2] === 0x33, 'файл начинается с ID3 (mp3)', head.toString('hex'));
  }
} catch (e) {
  failed++;
  console.error('ОШИБКА:', e && e.stack ? e.stack : e);
} finally {
  try { ws && ws.close(); } catch (e) { /* ignore */ }
  try { child.kill(); } catch (e) { /* ignore */ }
  await sleep(800);
  try { spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch (e) { /* ignore */ }
}

console.log(`\nИтого: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
