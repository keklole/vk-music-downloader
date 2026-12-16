/*
 * VK Music Downloader — мост в MAIN-мире страницы (document_start).
 * Умеет то, что недоступно изолированному content script:
 *  - читает данные трека из React-дерева (apiAudio: id, owner_id, url, artist, title);
 *  - декодирует обфусцированные ссылки VK;
 *  - запрашивает ссылку на поток у самого VK (al_audio.php?act=reload_audios).
 * Общение с content.js — через window.postMessage (tag: 'vkmd').
 */
(function () {
  'use strict';
  if (window.__vkmdPage) return;
  window.__vkmdPage = true;

  const TAG = 'vkmd';
  const NS = window.VKMD || {};
  const decodeUrl = NS.decodeUrl || ((u) => u);

  function getUserId() {
    try {
      if (window.vk && window.vk.id) return +window.vk.id || 0;
      const m = (document.head && document.head.textContent || '').match(/\bid:\s?(\d+)/);
      if (m) return +m[1];
    } catch (e) { /* ignore */ }
    return 0;
  }

  function decode(url) {
    try { return decodeUrl(url, getUserId()); } catch (e) { return url; }
  }

  /* ---------- данные трека ---------- */

  // Универсальный поиск аудио-объекта в props (новая SPA VK Музыки: имена полей могут отличаться).
  function looksLikeAudioObj(o, expId, expOwner) {
    if (!o || typeof o !== 'object') return false;
    const hasUrl = typeof o.url === 'string' && /^(https?:|\/\/)/.test(o.url);
    const hasId = o.id !== undefined || o.audio_id !== undefined || o.track_id !== undefined;
    const hasTitle = typeof o.title === 'string' && o.title.length > 0;
    const hasArtist = typeof o.artist === 'string' || typeof o.performer === 'string';
    // вложения сообщений VK могут не содержать готовый url — хватит id + названия (+ исполнителя)
    const rich = hasId && hasTitle && (hasArtist || hasUrl);
    if (!((hasUrl && (hasId || o.title || o.artist)) || rich)) return false;
    if (expId !== null && expId !== undefined) {
      const id = o.id !== undefined ? o.id : (o.audio_id !== undefined ? o.audio_id : o.track_id);
      if (String(id) !== String(expId)) return false;
      if (expOwner !== null && expOwner !== undefined && o.owner_id !== undefined && String(o.owner_id) !== String(expOwner)) return false;
    }
    return true;
  }

  function scanPropsForAudio(root, expId, expOwner) {
    const seen = new Set();
    const queue = [{ v: root, d: 0 }];
    let steps = 0;
    while (queue.length && steps++ < 1500) {
      const item = queue.shift();
      const v = item.v;
      if (!v || typeof v !== 'object' || seen.has(v)) continue;
      seen.add(v);
      if (Array.isArray(v)) {
        if (item.d < 6) for (const x of v) if (x && typeof x === 'object') queue.push({ v: x, d: item.d + 1 });
        continue;
      }
      if (looksLikeAudioObj(v, expId, expOwner)) return v;
      if (item.d >= 6) continue;
      let keys;
      try { keys = Object.keys(v); } catch (e) { continue; }
      for (let i = 0; i < keys.length && i < 80; i++) {
        const k = keys[i];
        if (k === 'children' || k === 'ref' || k === '_owner') continue;
        let val;
        try { val = v[k]; } catch (e) { continue; }
        if (val && typeof val === 'object') queue.push({ v: val, d: item.d + 1 });
      }
    }
    return null;
  }

  function walkFiber(el, expId, expOwner) {
    let cur = el;
    for (let up = 0; cur && up < 6; up++, cur = cur.parentElement) {
      let key = null;
      try { key = Object.keys(cur).find((k) => k.indexOf('__reactFiber') === 0); } catch (e) { /* ignore */ }
      if (!key) continue;
      let fiber = cur[key];
      let depth = 0;
      while (fiber && depth++ < 80) {
        const p = fiber.memoizedProps;
        if (p && typeof p === 'object') {
          const hit =
            (p.track && p.track.entity && p.track.entity.apiAudio) ||
            (p.episode && p.episode.entity && p.episode.entity.apiAudio) ||
            (p.audio && p.audio.id !== undefined && p.audio.url ? p.audio : null) ||
            (p.audio && p.audio.entity && p.audio.entity.apiAudio) ||
            p.originalAttachment ||
            (p.track && p.track.data && p.track.data.apiAudio) ||
            (p.episode && p.episode.data && p.episode.data.apiAudio);
          if (hit && typeof hit === 'object' && (hit.id !== undefined || hit.url)) {
            if (expId === null || expId === undefined || hit.id === undefined || String(hit.id) === String(expId)) return hit;
          }
          const gen = scanPropsForAudio(p, expId, expOwner);
          if (gen) return gen;
        }
        fiber = fiber.return;
      }
    }
    return null;
  }

  function extractInfo(row) {
    if (!row) return null;
    // id/owner из ссылки на трек в строке (есть и в новой SPA) — чтобы не перепутать трек
    let expId = null;
    let expOwner = null;
    let link = row.querySelector ? row.querySelector('a[href*="/audio"]') : null;
    if (link) {
      const hm = /\/audio(-?\d+)_(\d+)/.exec(link.getAttribute('href') || '');
      if (hm) { expOwner = hm[1]; expId = hm[2]; }
    }
    const f = walkFiber(row, expId, expOwner);
    if (f) {
      const id = f.id !== undefined ? f.id : (f.audio_id !== undefined ? f.audio_id : f.track_id);
      const owner = f.owner_id !== undefined ? f.owner_id : (f.ownerId !== undefined ? f.ownerId : '');
      const ids = id !== undefined && owner !== ''
        ? `${owner}_${id}${f.access_key ? '_' + f.access_key : ''}`
        : '';
      return {
        ids,
        artist: String(f.artist || f.performer || ''),
        title: String(f.title || ''),
        subtitle: f.subtitle ? String(f.subtitle) : '',
        duration: f.duration || 0,
        url: f.url ? String(f.url) : ''
      };
    }

    if (link) {
      const href = link.getAttribute('href') || '';
      const m = /\/audio(-?\d+)_(\d+)(?:_([0-9a-fA-F]+))?/.exec(href);
      if (m) {
        const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
        const titleEl = row.querySelector('[data-testid$="_Title"]');
        const artistEl = row.querySelector('[data-testid$="_Authors"]') || row.querySelector('[data-testid$="_Author"]');
        let title = titleEl ? clean(titleEl.textContent) : clean(link.textContent);
        let artist = artistEl ? clean(artistEl.textContent) : '';
        if (!artist) {
          // Новая SPA: в строке «Название / Исполнитель / 2:35» (иногда название и исполнитель в одной строке)
          const lines = String(row.innerText || row.textContent || '').split('\n').map(clean).filter(Boolean)
            .filter((l) => !/^\d{1,2}:\d{2}$/.test(l));
          const li = lines.findIndex((l) => l === title || (title && l.indexOf(title) !== -1));
          if (li !== -1) {
            if (lines[li] !== title) artist = clean(lines[li].slice(lines[li].indexOf(title) + title.length));
            if (!artist && lines[li + 1]) artist = lines[li + 1];
          }
          if (!artist && lines.length && lines[0] !== title) artist = lines[0];
        }
        return {
          ids: m[1] + '_' + m[2] + (m[3] ? '_' + m[3] : ''),
          artist,
          title,
          subtitle: '', duration: 0, url: ''
        };
      }
    }

    if (row.getAttribute && row.getAttribute('data-testid') === 'MusicAudio_TrackBlock') {
      const pm = /\/audio(-?\d+)_(\d+)(?:_([0-9a-f]+))?/.exec(location.pathname);
      if (pm) {
        const tEl = row.querySelector('[data-testid="AudioAudioPage_Title"]') || document.querySelector('[data-testid="AudioAudioPage_Title"]');
        const aEl = row.querySelector('[data-testid="MusicAudio_Author"]') || document.querySelector('[data-testid="MusicAudio_Author"]');
        return {
          ids: pm[1] + '_' + pm[2] + (pm[3] ? '_' + pm[3] : ''),
          artist: aEl ? (aEl.textContent || '').trim() : '',
          title: tEl ? (tEl.textContent || '').trim() : '',
          subtitle: '', duration: 0, url: ''
        };
      }
    }
    return null;
  }

  /* ---------- получение ссылки на поток ---------- */

  function extractFromReload(json) {
    const p = json && json.payload;
    if (!p) return null;
    const list = p[1] && p[1][0];
    let track = null;
    if (Array.isArray(list)) {
      if (Array.isArray(list[0]) || (list[0] && typeof list[0] === 'object')) track = list[0];
      else track = list;
    }
    if (Array.isArray(track)) {
      if (typeof track[2] === 'string') {
        const d = decode(track[2]);
        if (/^https?:/i.test(d)) return d;
      }
      for (const v of track) {
        if (typeof v === 'string' && /^https?:\/\//i.test(v) && v.indexOf('audio_api_unavailable') === -1) return v;
      }
    }
    /* запасной вариант — рекурсивный поиск ссылки в payload */
    const seen = new Set();
    let firstHttp = null;
    function walk(node, depth) {
      if (depth > 6 || node == null) return null;
      if (typeof node === 'string') {
        if (node.indexOf('audio_api_unavailable') !== -1) {
          const d = decode(node);
          if (/^https?:/i.test(d)) return d;
        } else if (/^https?:\/\//i.test(node) && !firstHttp) {
          firstHttp = node;
        }
        return null;
      }
      if (typeof node !== 'object' || seen.has(node)) return null;
      seen.add(node);
      const keys = Array.isArray(node) ? node.keys() : Object.keys(node);
      for (const k of keys) {
        const r = walk(node[k], depth + 1);
        if (r) return r;
      }
      return null;
    }
    return walk(p, 0) || firstHttp;
  }

  async function resolveUrl(info) {
    if (!info) return null;
    if (info.url) {
      const d = decode(info.url);
      if (/^https?:/i.test(d)) return d;
    }
    const parts = String(info.ids || '').split('_');
    if (parts.length < 2 || !parts[0] || !parts[1]) return null;
    const variants = [];
    if (parts[2]) variants.push(`${parts[0]}_${parts[1]}_${parts[2]}`);
    variants.push(`${parts[0]}_${parts[1]}_`);

    for (const ids of variants) {
      try {
        const r = await fetch(location.origin + '/al_audio.php?act=reload_audios', {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'X-Requested-With': 'XMLHttpRequest'
          },
          body: 'al=1&audio_ids=' + encodeURIComponent(ids)
        });
        if (!r.ok) continue;
        const json = await r.json();
        const url = extractFromReload(json);
        if (url) return url;
      } catch (e) {
        console.warn('[VKMD page] reload_audios:', e && e.message ? e.message : e);
      }
    }
    return null;
  }

  /* ---------- RPC ---------- */

  function reply(reqId, result, error) {
    window.postMessage({ tag: TAG, dir: 'page', reqId, result, error: error || undefined }, '*');
  }

  window.addEventListener('message', function (e) {
    if (e.source && e.source !== window) return;
    const d = e.data;
    if (!d || d.tag !== TAG || d.dir !== 'cs') return;

    if (d.type === 'ping') {
      reply(d.reqId, { ok: true });
      return;
    }

    if (d.type === 'info') {
      let info = null;
      try {
        const row = document.querySelector('[data-vkmd-key="' + String(d.key).replace(/[^0-9a-zA-Z_-]/g, '') + '"]');
        info = row ? extractInfo(row) : null;
      } catch (err) {
        console.warn('[VKMD page] info:', err);
      }
      if (info) reply(d.reqId, info);
      else reply(d.reqId, null, 'не удалось определить трек в этой строке');
      return;
    }

    if (d.type === 'resolve') {
      resolveUrl(d.info).then(
        (url) => {
          if (url) reply(d.reqId, { url });
          else reply(d.reqId, null, 'VK не отдал ссылку на трек (возможно, он недоступен для вашего аккаунта)');
        },
        (err) => reply(d.reqId, null, err && err.message ? err.message : 'ошибка получения ссылки')
      );
    }
  });
})();
