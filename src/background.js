/*
 * VK Music Downloader — service worker.
 * Запасной загрузчик байтов в обход CORS: content script просит
 * {type:'vkmd:fetch', url}, получает {ok:true, b64}. Доступ ограничен
 * host_permissions в manifest.json.
 */
'use strict';

const MAX_BYTES = 200 * 1024 * 1024;

function toBase64(bytes) {
  const CHUNK = 0x8000;
  let bin = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
  if (!msg || msg.type !== 'vkmd:fetch' || !sender || sender.id !== chrome.runtime.id) return;

  (async function () {
    try {
      const u = new URL(msg.url);
      if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('недопустимый протокол');
      const r = await fetch(u.href, { credentials: 'omit', redirect: 'follow' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const buf = new Uint8Array(await r.arrayBuffer());
      if (buf.length > MAX_BYTES) throw new Error('слишком большой файл');
      sendResponse({ ok: true, b64: toBase64(buf) });
    } catch (e) {
      sendResponse({ ok: false, error: e && e.message ? e.message : String(e) });
    }
  })();

  return true;
});
