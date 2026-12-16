/*
 * Тесты VK Music Downloader (Node 18+; для HLS-тестов нужен ffmpeg/ffprobe в PATH).
 * Запуск: node tests/run-tests.mjs
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import '../src/decoder.js';
import '../src/hls.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const FIX = join(HERE, 'fixtures');
const OUT = join(HERE, 'out');

const NS = globalThis.VKMD;
let passed = 0;
let failed = 0;
function ok(cond, name, extra) {
  if (cond) { passed++; console.log('  PASS', name); }
  else { failed++; console.log('  FAIL', name, extra === undefined ? '' : '→ ' + extra); }
}

/* ======================= 1. Декодер ======================= */

const { ALPHA, permute } = NS._decoder;

function b64Encode(str) {
  let out = '';
  for (let i = 0; i < str.length; i += 3) {
    const b1 = str.charCodeAt(i);
    const b2 = i + 1 < str.length ? str.charCodeAt(i + 1) : NaN;
    const b3 = i + 2 < str.length ? str.charCodeAt(i + 2) : NaN;
    const c1 = b1 >> 2;
    const c2 = ((b1 & 3) << 4) | (isNaN(b2) ? 0 : b2 >> 4);
    const c3 = isNaN(b2) ? 64 : ((b2 & 15) << 2) | (isNaN(b3) ? 0 : b3 >> 6);
    const c4 = isNaN(b3) ? 64 : b3 & 63;
    out += ALPHA.charAt(c1) + ALPHA.charAt(c2);
    if (!isNaN(b2)) out += ALPHA.charAt(c3);
    if (!isNaN(b3)) out += ALPHA.charAt(c4);
  }
  return out;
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
  r: invR,
  s: invS,
  i: (t, seed, uid) => invS(t, seed ^ (uid | 0)),
  x: (t, c) => { const k = String(c).charCodeAt(0); let o = ''; for (let i = 0; i < t.length; i++) o += String.fromCharCode(t.charCodeAt(i) ^ k); return o; }
};
function encodeUrl(plain, uid, ops) {
  let data = plain;
  for (const op of ops) {
    const [name, ...args] = op;
    data = inverses[name](data, ...args, uid);
  }
  const opsStr = ops.map((op) => op.join('\v')).join('\t');
  return 'https://vk.com/audio_api_unavailable?extra=' + b64Encode(data) + '#' + b64Encode(opsStr);
}
function randomOps(rnd) {
  const ops = [['v']];
  const n = 2 + Math.floor(rnd() * 3);
  for (let k = 0; k < n; k++) {
    const kind = ['r', 's', 'i', 'x'][Math.floor(rnd() * 4)];
    if (kind === 'r') ops.push(['r', String(1 + Math.floor(rnd() * 60))]);
    else if (kind === 's') ops.push(['s', String(1 + Math.floor(rnd() * 80))]);
    else if (kind === 'i') ops.push(['i', String(1 + Math.floor(rnd() * 80))]);
    else ops.push(['x', String(33 + Math.floor(rnd() * 90))]);
  }
  return ops;
}

console.log('1. Декодер VK-ссылок');
{
  const plain = 'https://sun9-77.userapi.com/impf/audio/abcdef123456.mp3?extra=AbCdEf&foo=1';
  ok(NS.decodeUrl(plain, 1) === plain, 'обычная ссылка не меняется');
  ok(NS.decodeUrl('https://vk.com/audio_api_unavailable?extra=bad#bad', 1).indexOf('audio_api_unavailable') !== -1, 'битая ссылка возвращается как есть');

  for (const uid of [0, 123456789, 987654321]) {
    const enc = encodeUrl(plain, uid, [['v'], ['r', '5'], ['i', '3'], ['x', 'W']]);
    ok(NS.decodeUrl(enc, uid) === plain, `roundtrip стандартных операций (uid=${uid})`);
    const encS = encodeUrl(plain, uid, [['v'], ['r', '7'], ['s', '13']]);
    ok(NS.decodeUrl(encS, uid) === plain, `roundtrip s-операции (uid=${uid})`);
  }

  let seed = 42;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  let good = 0;
  const TOTAL = 200;
  for (let t = 0; t < TOTAL; t++) {
    const uid = Math.floor(rnd() * 1e9);
    const enc = encodeUrl(plain, uid, randomOps(rnd));
    if (NS.decodeUrl(enc, uid) === plain) good++;
  }
  ok(good === TOTAL, `случайные цепочки операций: ${good}/${TOTAL}`);

  /* исторический пример из статьи на Habr (2018) — проверяем, что декодер не падает */
  const sample = 'https://m.vk.com/mp3/audio_api_unavailable.mp3?extra=AeL2rMfFyZzlD3HkyvfnvNvLx1KOqw5UDfuXCOTvttm4ts1OBJnYELvHyxvODI9fnM9YztD5A3iOyI14sxv2mNiXt3iTzdLInduXzvG9C2uVr3b5mezinfj2lJbpDhGYC25rDxbwsOPQmg1eu2Pbyxr3ntPowNLhDMrrDs8XnKu2sOuOyO8XzMf1otDmBtL6BNvllNjZx3aZuLHpq3aOBvvhzenJnZKTzKnMuwfKBI4TquffrtzKv2nymMyVDu1LzJnuwMLxwMm/BeTcserWlun3ExLVBG#AqSZntu';
  const dec = NS.decodeUrl(sample, 0);
  console.log('     пример 2018:', dec.slice(0, 90) + (dec.length > 90 ? '…' : ''));
}

/* ======================= 2. Имя файла ======================= */

console.log('2. Имя файла');
{
  ok(NS.sanitizeName('AC/DC - Back: In Black?') === 'AC DC - Back In Black', 'запрещённые символы', NS.sanitizeName('AC/DC - Back: In Black?'));
  ok(NS.sanitizeName('  ...  ', 'fallback') === 'fallback', 'пустое имя → fallback');
  ok(NS.sanitizeName('CON') === '_CON', 'зарезервированное имя Windows');
  ok(NS.sanitizeName('A &amp; B') === 'A & B', 'HTML-сущности');
  ok(NS.sanitizeName('x'.repeat(300)).length === 140, 'ограничение длины');
}

/* ======================= 3. HLS-конвейер ======================= */

function ff(args, cwd) {
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: ['ignore', 'pipe', 'pipe'], cwd: cwd || ROOT });
}
function probe(file) {
  const out = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration,format_name:stream=codec_name,codec_type', '-of', 'json', file], { encoding: 'utf8' });
  return JSON.parse(out);
}

function makeFixtures() {
  rmSync(FIX, { recursive: true, force: true });
  const dirs = ['ts', 'ts_aes', 'aac_ts', 'fmp4', 'plain'];
  for (const d of dirs) mkdirSync(join(FIX, d), { recursive: true });
  const sine = ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=13'];

  // a) MP3 в MPEG-TS, без шифрования
  ff([...sine, '-c:a', 'libmp3lame', '-b:a', '128k', '-f', 'hls', '-hls_time', '4', '-hls_playlist_type', 'vod',
    '-hls_segment_filename', join(FIX, 'ts', 'seg%03d.ts'), join(FIX, 'ts', 'index.m3u8')]);

  // b) MP3 в MPEG-TS, AES-128
  const key = Buffer.from('00112233445566778899aabbccddeeff', 'hex');
  writeFileSync(join(FIX, 'ts_aes', 'enc.key'), key);
  writeFileSync(join(FIX, 'ts_aes', 'keyinfo.txt'), 'enc.key\n' + join(FIX, 'ts_aes', 'enc.key').replace(/\\/g, '/') + '\n00000000000000000000000000000042\n');
  ff([...sine, '-c:a', 'libmp3lame', '-b:a', '128k', '-f', 'hls', '-hls_time', '4', '-hls_playlist_type', 'vod',
    '-hls_key_info_file', join(FIX, 'ts_aes', 'keyinfo.txt'),
    '-hls_segment_filename', join(FIX, 'ts_aes', 'seg%03d.ts'), join(FIX, 'ts_aes', 'index.m3u8')]);

  // c) AAC (ADTS) в MPEG-TS
  ff([...sine, '-c:a', 'aac', '-b:a', '128k', '-f', 'hls', '-hls_time', '4', '-hls_playlist_type', 'vod',
    '-hls_segment_filename', join(FIX, 'aac_ts', 'seg%03d.ts'), join(FIX, 'aac_ts', 'index.m3u8')]);

  // d) fMP4 (init + m4s) — запускаем в папке fmp4, чтобы #EXT-X-MAP был относительным
  ff([...sine, '-c:a', 'aac', '-b:a', '128k', '-f', 'hls', '-hls_time', '4', '-hls_playlist_type', 'vod',
    '-hls_segment_type', 'fmp4', '-hls_fmp4_init_filename', 'init.mp4',
    '-hls_segment_filename', 'seg%03d.m4s', 'index.m3u8'], join(FIX, 'fmp4'));

  // e) прямой mp3-файл
  ff([...sine, '-c:a', 'libmp3lame', '-b:a', '128k', join(FIX, 'plain', 'track.mp3')]);

  // f) master-плейлист → ts/index.m3u8
  writeFileSync(join(FIX, 'master.m3u8'),
    '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=64000,CODECS="mp4a.40.34"\nts/index.m3u8\n');
}

function localFetcher() {
  const calls = [];
  const fn = async (url) => {
    calls.push(url);
    const u = new URL(url);
    if (u.hostname !== 'cdn.test') throw new Error('неожиданный хост: ' + u.hostname);
    const p = join(FIX, decodeURIComponent(u.pathname).replace(/^\/+/, ''));
    if (!existsSync(p)) throw new Error('нет файла: ' + p);
    return new Uint8Array(readFileSync(p));
  };
  fn.calls = calls;
  return fn;
}

console.log('3. HLS-конвейер (ffmpeg-фикстуры)');
if (!existsSync(FIX)) makeFixtures();
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

async function caseRun(name, url, expectations) {
  const fetchBytes = localFetcher();
  let lastProgress = null;
  let res;
  try {
    res = await NS.runPipeline(url, fetchBytes, (f, t) => { lastProgress = [f, t]; });
  } catch (e) {
    ok(false, name, 'исключение: ' + (e && e.message));
    return;
  }
  ok(!!res && res.bytes.length > 1000, `${name}: получены байты (${res.bytes.length})`);
  ok(res.ext === expectations.ext, `${name}: расширение ${res.ext} (ожидалось ${expectations.ext})`);
  ok(lastProgress && lastProgress[0] === 1, `${name}: прогресс дошёл до 100%`);
  const outFile = join(OUT, name + res.ext);
  writeFileSync(outFile, res.bytes);
  let info;
  try { info = probe(outFile); } catch (e) { ok(false, `${name}: ffprobe`, e.message); return; }
  const stream = info.streams.find((s) => s.codec_type === 'audio');
  const dur = parseFloat(info.format.duration);
  ok(!!stream && stream.codec_name === expectations.codec, `${name}: кодек ${stream && stream.codec_name} (ожидалось ${expectations.codec})`);
  ok(dur > 11 && dur < 15, `${name}: длительность ${dur.toFixed(2)} c ≈ 13 c`);
  console.log(`     → ${outFile}`);
}

await caseRun('mp3-ts', 'https://cdn.test/ts/index.m3u8', { ext: '.mp3', codec: 'mp3' });
await caseRun('mp3-ts-aes', 'https://cdn.test/ts_aes/index.m3u8', { ext: '.mp3', codec: 'mp3' });
await caseRun('aac-ts', 'https://cdn.test/aac_ts/index.m3u8', { ext: '.aac', codec: 'aac' });
await caseRun('fmp4', 'https://cdn.test/fmp4/index.m3u8', { ext: '.m4a', codec: 'aac' });
await caseRun('master', 'https://cdn.test/master.m3u8', { ext: '.mp3', codec: 'mp3' });
{
  const fetchBytes = localFetcher();
  const res = await NS.runPipeline('https://cdn.test/plain/track.mp3', fetchBytes, () => {});
  ok(res.ext === '.mp3' && res.codec === 'mp3', 'прямой mp3 без плейлиста распознан', JSON.stringify([res.ext, res.codec]));
  writeFileSync(join(OUT, 'direct.mp3'), res.bytes);
  const info = probe(join(OUT, 'direct.mp3'));
  ok(info.streams[0].codec_name === 'mp3' && parseFloat(info.format.duration) > 12, 'прямой mp3 декодируется ffprobe');
}

/* AES: побайтовая проверка расшифровки сегмента */
{
  const cipher = new Uint8Array(readFileSync(join(FIX, 'ts_aes', 'seg000.ts')));
  const key = new Uint8Array(readFileSync(join(FIX, 'ts_aes', 'enc.key')));
  const iv = NS.hexIv('0x00000000000000000000000000000042');
  const plain = await NS.decryptAes128Cbc(cipher, key, iv);
  ok(NS.isTs(plain), 'AES-128-CBC: расшифрованный сегмент — валидный MPEG-TS');
  ok(!NS.isTs(cipher), 'AES-128-CBC: зашифрованный сегмент не похож на TS');
}

console.log(`\nИтого: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
