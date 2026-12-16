/*
 * VK Music Downloader — декодер ссылок VK вида
 *   https://vk.com/audio_api_unavailable?extra=<base64>#<base64 операций>
 * Алгоритм: v (reverse), r (сдвиг по алфавиту), s (перестановка),
 * i (перестановка с XOR по user_id), x (XOR). Работает и в браузере, и в Node.
 */
(function (g) {
  'use strict';
  const NS = (g.VKMD = g.VKMD || {});

  const ALPHA = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMN0PQRSTUVWXYZO123456789+/=';

  function b64Decode(str) {
    if (!str || str.length % 4 === 1) return false;
    let out = '', n = 0, pos = 0;
    while (pos < str.length) {
      const ch = str.charAt(pos);
      if (ch === '=') { pos++; continue; }
      const i = ALPHA.indexOf(ch);
      if (i === -1) break;
      n = pos % 4 ? 64 * n + i : i;
      if (pos++ % 4) out += String.fromCharCode(255 & (n >> ((-2 * pos) & 6)));
    }
    return out;
  }

  function permute(len, seed) {
    const arr = [];
    let s = len;
    seed = Math.abs(seed);
    while (s--) {
      seed = ((len * (s + 1)) ^ (seed + s)) % len;
      arr[s] = seed;
    }
    return arr;
  }

  const ops = {
    v(t) { return t.split('').reverse().join(''); },
    r(t, shift) {
      const chars = t.split('');
      const full = ALPHA + ALPHA;
      shift = (+shift || 0) % full.length;
      for (let i = chars.length; i--;) {
        const idx = full.indexOf(chars[i]);
        if (~idx) chars[i] = full.charAt((idx - shift + full.length) % full.length);
      }
      return chars.join('');
    },
    s(t, seed) {
      if (!t.length) return t;
      const perm = permute(t.length, seed);
      const arr = t.split('');
      for (let a = 0; ++a < t.length;) {
        arr[a] = arr.splice(perm[t.length - 1 - a], 1, arr[a])[0];
      }
      return arr.join('');
    },
    i(t, seed, userId) { return ops.s(t, seed ^ (userId | 0)); },
    x(t, c) {
      const code = String(c).charCodeAt(0);
      let out = '';
      for (let i = 0; i < t.length; i++) out += String.fromCharCode(t.charCodeAt(i) ^ code);
      return out;
    }
  };

  function decodeUrl(url, userId) {
    if (typeof url !== 'string' || url.indexOf('audio_api_unavailable') === -1) return url;
    const parts = url.split('?extra=');
    if (parts.length < 2) return url;
    const seg = parts[1].split('#');
    let data = seg[0] ? b64Decode(seg[0]) : '';
    const opsStr = seg[1] ? b64Decode(seg[1]) : '';
    if (typeof opsStr !== 'string' || !data) return url;
    const list = opsStr ? opsStr.split('\t') : [];
    for (let i = list.length; i--;) {
      const op = list[i].split('\v');
      const fn = op[0];
      const rest = op.slice(1);
      if (!ops[fn]) return url;
      data = ops[fn].apply(null, [data].concat(rest, [userId | 0]));
    }
    return data && data.indexOf('http') === 0 ? data : url;
  }

  NS.decodeUrl = decodeUrl;
  NS._decoder = { ALPHA, b64Decode, permute, ops };
})(typeof globalThis !== 'undefined' ? globalThis : window);
