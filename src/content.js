/*
 * VK Music Downloader — content script (изолированный мир).
 * Добавляет кнопку скачивания в каждую строку трека и качает файл:
 *   данные трека + ссылка (через page.js) → поток (mp3 или HLS) → сборка в памяти → сохранение.
 */
(function () {
  'use strict';
  if (window.__vkmdCs) return;
  window.__vkmdCs = true;

  const TAG = 'vkmd';
  const ROW_RE = /^(?:AudioLayer_PlaybackQueue_)?(?:MusicTrack|PodcastEpisodes?)(?:Cell|Row|Item)$|^MusicAudio_TrackBlock$/;
  // Ссылка на трек в новой SPA VK Музыки: /audio{owner}_{id}[_{hex access_key}]
  const AUDIO_HREF_RE = /\/audio(-?\d+)_(\d+)(?:_([0-9a-fA-F]+))?\/?(?:$|[?#])/;

  /* ---------- диагностика для popup ---------- */
  // Регистрируем до проверки NS: важно знать, что скрипт вообще запустился.
  try {
    chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
      if (!msg || msg.type !== 'vkmd:diag') return;
      const NS0 = globalThis.VKMD;
      let rows = 0, buttons = 0, newRows = 0, anchors = 0, msgCards = 0;
      try {
        document.querySelectorAll('[data-testid]').forEach(function (el) {
          if (ROW_RE.test(el.getAttribute('data-testid') || '')) rows++;
        });
        buttons = document.querySelectorAll('.vkmd-btn').length;
        newRows = document.querySelectorAll('[data-vkmd-row]').length;
        msgCards = document.querySelectorAll('.vkmd-msg-host').length;
        document.querySelectorAll('a[href*="/audio"]').forEach(function (a) {
          if (AUDIO_HREF_RE.test(a.getAttribute('href') || '')) anchors++;
        });
      } catch (e) { /* ignore */ }
      const out = {
        ok: true,
        readyState: document.readyState,
        rows: rows,
        newRows: newRows,
        msgCards: msgCards,
        audioAnchors: anchors,
        buttons: buttons,
        hasPipeline: !!(NS0 && NS0.runPipeline),
        url: location.href,
        title: document.title,
        pageBridge: false
      };
      try { out.hover = JSON.parse(document.documentElement.getAttribute('data-vkmd-hover') || 'null'); } catch (e) { /* ignore */ }
      rpc('ping', {}, 1500).then(
        function () { out.pageBridge = true; sendResponse(out); },
        function () { out.pageBridge = false; sendResponse(out); }
      );
      return true;
    });
  } catch (e) { /* ignore */ }
  const ICON = '<svg class="vkmd-ico" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/></svg>';

  const NS = globalThis.VKMD;
  if (!NS || !NS.runPipeline) {
    console.warn('[VKMD] модули не загружены');
    return;
  }

  /* ---------- RPC к page.js ---------- */

  let reqSeq = 0;
  const pending = new Map();

  window.addEventListener('message', function (e) {
    if (e.source && e.source !== window) return;
    const d = e.data;
    if (!d || d.tag !== TAG || d.dir !== 'page' || !d.reqId) return;
    const p = pending.get(d.reqId);
    if (!p) return;
    pending.delete(d.reqId);
    clearTimeout(p.timer);
    if (d.error) p.reject(new Error(d.error));
    else p.resolve(d.result);
  });

  function rpc(type, payload, timeoutMs) {
    return new Promise(function (resolve, reject) {
      const reqId = ++reqSeq;
      const timer = setTimeout(function () {
        pending.delete(reqId);
        reject(new Error('VK не ответил вовремя'));
      }, timeoutMs || 3000);
      pending.set(reqId, { resolve, reject, timer });
      window.postMessage(Object.assign({ tag: TAG, dir: 'cs', type, reqId }, payload || {}), '*');
    });
  }

  /* ---------- сеть ---------- */

  async function directFetch(url) {
    const ctrl = new AbortController();
    const timer = setTimeout(function () { ctrl.abort(); }, 60000);
    try {
      // CDN VK отдаёт аудио по подписанным ссылкам: куки не нужны,
      // а с credentials:'include' браузер блокирует ответ (ACAO: *).
      const r = await fetch(url, { credentials: 'omit', signal: ctrl.signal });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return new Uint8Array(await r.arrayBuffer());
    } finally {
      clearTimeout(timer);
    }
  }

  function base64ToBytes(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function bgFetch(url) {
    return new Promise(function (resolve, reject) {
      try {
        chrome.runtime.sendMessage({ type: 'vkmd:fetch', url: url }, function (resp) {
          const le = chrome.runtime.lastError;
          if (le) { reject(new Error(le.message)); return; }
          if (!resp || !resp.ok) { reject(new Error((resp && resp.error) || 'фоновый запрос не удался')); return; }
          resolve(base64ToBytes(resp.b64));
        });
      } catch (e) { reject(e); }
    });
  }

  async function fetchBytes(url) {
    try {
      return await directFetch(url);
    } catch (e) {
      console.info('[VKMD] прямой запрос не удался, пробую через фон:', e && e.message ? e.message : e);
      return await bgFetch(url);
    }
  }

  /* ---------- сохранение ---------- */

  function mimeFor(ext) {
    if (ext === '.mp3') return 'audio/mpeg';
    if (ext === '.m4a') return 'audio/mp4';
    if (ext === '.aac') return 'audio/aac';
    if (ext === '.ts') return 'video/mp2t';
    return 'application/octet-stream';
  }

  function saveBytes(bytes, filename, mime) {
    const blob = new Blob([bytes], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
  }

  /* ---------- уведомление ---------- */

  let toastEl = null;
  let toastTimer = 0;

  function toast(text, isError) {
    if (!toastEl || !toastEl.isConnected) {
      toastEl = document.createElement('div');
      toastEl.className = 'vkmd-toast';
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = text;
    toastEl.classList.toggle('vkmd-toast-error', !!isError);
    toastEl.classList.add('vkmd-toast-show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.classList.remove('vkmd-toast-show'); }, isError ? 6000 : 3500);
  }

  /* ---------- кнопка ---------- */

  let keySeq = 0;
  const rowKeys = new WeakMap();

  function keyFor(row) {
    let k = rowKeys.get(row);
    if (!k) {
      k = String(++keySeq);
      rowKeys.set(row, k);
      row.setAttribute('data-vkmd-key', k);
    }
    return k;
  }

  function findMount(row) {
    const dur = row.querySelector('[data-testid$="_Duration"], [data-testid*="_Duration"]');
    if (dur && dur.parentElement) return { mount: dur.parentElement, before: dur.nextSibling };
    const actions = row.querySelector('[data-testid="audiorow-actions"]');
    if (actions) return { mount: actions, before: null };
    const group = row.querySelector('[data-testid="MusicAudio_ActionsGroup"]');
    if (group) return { mount: group, before: null };
    return { mount: row, before: null };
  }

  function setState(btn, state) {
    btn.classList.remove('vkmd-loading', 'vkmd-done', 'vkmd-error');
    if (state) btn.classList.add('vkmd-' + state);
  }

  async function handleDownload(row, btn, infoHint) {
    if (btn.classList.contains('vkmd-loading')) return;
    setState(btn, 'loading');
    btn.title = 'Получаю ссылку…';
    let filename = '';
    try {
      const info = infoHint || (await rpc('info', { key: keyFor(row) }));
      if (!info || (!info.ids && !info.url)) throw new Error('не удалось определить трек');

      btn.title = 'Получаю ссылку…';
      const resolved = await rpc('resolve', { info: info }, 25000);
      if (!resolved || !resolved.url) throw new Error('VK не отдал ссылку на трек');

      const base = NS.sanitizeName(
        [info.artist, info.title].filter(Boolean).join(' - ') ||
          ('vk-track-' + String(info.ids || '').replace(/[^0-9a-zA-Z_-]/g, '')),
        'vk-track'
      );

      const result = await NS.runPipeline(resolved.url, fetchBytes, function (frac, text) {
        btn.title = (text || 'Загрузка…') + ' · ' + Math.round((frac || 0) * 100) + '%';
      });

      filename = base + (result.ext || '.mp3');
      saveBytes(result.bytes, filename, mimeFor(result.ext));

      btn.title = 'Скачано: ' + filename;
      setState(btn, 'done');
      toast('Сохранено: ' + filename);
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      btn.title = 'Ошибка: ' + msg;
      setState(btn, 'error');
      toast('Не скачалось: ' + msg, true);
      console.warn('[VKMD] не удалось скачать трек:', err);
    } finally {
      setTimeout(function () {
        if (!btn.isConnected) return;
        setState(btn, null);
        btn.title = 'Скачать трек';
      }, 4000);
    }
  }

  function makeButton(row) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'vkmd-btn';
    btn.title = 'Скачать трек';
    btn.setAttribute('aria-label', 'Скачать трек');
    btn.innerHTML = ICON + '<span class="vkmd-spin" aria-hidden="true"></span>';
    keyFor(row);

    btn.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      handleDownload(row, btn, null);
    });
    try {
      btn.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
      btn.addEventListener('mousedown', function (e) { e.stopPropagation(); });
      btn.addEventListener('pointerup', function (e) { e.stopPropagation(); });
      btn.addEventListener('mouseup', function (e) { e.stopPropagation(); });
      btn.addEventListener('touchstart', function (e) { e.stopPropagation(); }, { passive: true });
    } catch (e) { /* ignore */ }
    return btn;
  }

  function injectButton(row) {
    if (row.__vkmdBtn && row.__vkmdBtn.isConnected) return;
    const btn = makeButton(row);
    const bar = actionsMount(row);
    if (bar) {
      btn.classList.add('vkmd-btn-flex', 'vkmd-btn-in-actions');
      bar.appendChild(btn);
    } else {
      const target = findMount(row);
      if (target.before) target.mount.insertBefore(btn, target.before);
      else target.mount.appendChild(btn);
    }
    row.__vkmdBtn = btn;
  }

  /* ---------- новая SPA VK Музыки (строки без data-testid) ---------- */

  function countAudioAnchors(el) {
    let n = 0;
    const links = el.querySelectorAll('a[href]');
    for (let i = 0; i < links.length; i++) {
      if (AUDIO_HREF_RE.test(links[i].getAttribute('href') || '')) n++;
    }
    return n;
  }

  // Строка трека = самый крупный контейнер вокруг ссылки на трек, пока в нём одна такая ссылка
  // и он не превращается в список (высота/число ссылок).
  function findRowForAnchor(a) {
    let row = a.parentElement || a;
    let cur = row;
    for (let i = 0; i < 15; i++) {
      const p = cur.parentElement;
      if (!p || p === document.body || p === document.documentElement) break;
      if (countAudioAnchors(p) > 1) break;
      const r = p.getBoundingClientRect ? p.getBoundingClientRect() : { height: 0 };
      if (r.height > 150) break;
      if (r.height === 0 && p.children.length > 8) break;
      row = p;
      // у строки нового интерфейса есть aria-disabled (VKUI ListItem)
      if (p.hasAttribute && p.hasAttribute('aria-disabled')) break;
      cur = p;
    }
    return row;
  }

  function rowHasTrackSigns(row) {
    if (!row) return false;
    if (/\b\d{1,2}:\d{2}\b/.test(row.innerText || row.textContent || '')) return true;
    if (row.querySelector('[aria-label="Начать прослушивание"], [aria-label="Пауза"], [aria-label="Воспроизвести"]')) return true;
    return !!row.querySelector('img');
  }

  // панель действий строки VK: audiorow-actions, внутри — role=group с иконками
  function actionsMount(row) {
    const actions = row.querySelector('[data-testid="audiorow-actions"]');
    if (!actions) return null;
    return actions.querySelector('[role="group"]') || actions;
  }

  function findMountNew(row) {
    // панель действий строки VK (сниппет / редактировать / дизлайк / микс / меню):
    // кнопку монтируем прямо в неё, чтобы она стояла в одном ряду с иконками VK
    // и не пряталась под hover-оверлеем
    const bar = actionsMount(row);
    if (bar) return { mount: bar, before: null, flex: true, actions: true };
    const cs = window.getComputedStyle(row);
    if (cs && cs.display && cs.display.indexOf('flex') !== -1 && (cs.flexDirection || 'row').indexOf('row') === 0) {
      return { mount: row, before: null, flex: true };
    }
    const els = row.querySelectorAll('span, div');
    for (let i = els.length - 1; i >= 0; i--) {
      const el = els[i];
      if (el.children.length === 0 && /^\d{1,2}:\d{2}$/.test((el.textContent || '').trim())) {
        const parent = el.parentElement;
        if (parent && parent !== row && parent !== document.body) return { mount: parent, before: el.nextSibling, flex: false };
        return { mount: row, before: el, flex: false };
      }
    }
    return { mount: row, before: null, flex: true };
  }

  function injectButtonNew(row) {
    const old = row.__vkmdBtn;
    if (old && old.isConnected) return;
    // панель действий VK исчезла вместе с кнопкой — возвращаем ту же кнопку на место, а не плодим новую
    if (old && old.classList.contains('vkmd-btn-in-actions') && row.hasAttribute('data-vkmd-row')) {
      mountRowButtonDefault(row, old);
      return;
    }
    const btn = makeButton(row);
    const target = findMountNew(row);
    if (target.flex) btn.classList.add('vkmd-btn-flex');
    if (target.actions) btn.classList.add('vkmd-btn-in-actions');
    if (target.before) target.mount.insertBefore(btn, target.before);
    else target.mount.appendChild(btn);
    row.__vkmdBtn = btn;
    if (!row.hasAttribute('data-vkmd-row')) row.setAttribute('data-vkmd-row', '1');
  }

  function insideOldRow(el) {
    let cur = el;
    let guard = 0;
    while (cur && guard++ < 30) {
      if (cur.getAttribute && ROW_RE.test(cur.getAttribute('data-testid') || '')) return true;
      const host = cur.closest ? cur.closest('[data-testid]') : null;
      if (!host || host === cur) {
        const h2 = cur.parentElement && cur.parentElement.closest ? cur.parentElement.closest('[data-testid]') : null;
        cur = h2;
      } else cur = host;
    }
    return false;
  }

  /* ---------- VK Сообщения: аудио-вложения AttachAudio ---------- */

  function msgCardMatches(el) {
    if (!el || el.nodeType !== 1) return false;
    const cls = typeof el.className === 'string' ? el.className : '';
    if (/(^|\s)AttachAudio(\s|$)/.test(cls)) return true;
    if (el.hasAttribute && el.hasAttribute('data-testid') && /audio/i.test(el.getAttribute('data-testid'))) {
      return /AttachAudio/.test(cls);
    }
    return false;
  }

  function findMsgCards(root) {
    const out = [];
    try {
      if (root.nodeType === 1 && msgCardMatches(root)) out.push(root);
      const els = root.querySelectorAll('button.AttachAudio, .AttachAudio, [class*="AttachAudio"]');
      for (let i = 0; i < els.length; i++) {
        const el = els[i];
        if (msgCardMatches(el) && !(el.closest && el.closest('.vkmd-btn'))) out.push(el);
      }
    } catch (e) { /* ignore */ }
    return out;
  }

  function injectMsgButton(card) {
    let btn = card.__vkmdBtn;
    if (btn && btn.isConnected && card.contains(btn)) return;
    card.classList.add('vkmd-msg-host');
    btn = makeButton(card);
    btn.classList.add('vkmd-btn-attach');
    card.appendChild(btn);
    card.__vkmdBtn = btn;
  }

  function scanMessageAudios(root) {
    if (!root || !root.querySelectorAll) return;
    const cards = findMsgCards(root);
    for (let i = 0; i < cards.length; i++) {
      const card = cards[i];
      if (card.hasAttribute && card.getAttribute('data-vkmd-msg') === 'skip') continue;
      const btn = card.__vkmdBtn;
      if (btn && btn.isConnected && card.contains(btn)) continue;
      // не трогаем обычные строки треков — у них свой обработчик
      if (card.closest && card.closest('[data-testid="MusicTrackRow"]')) continue;
      injectMsgButton(card);
    }
  }

  function scanAudioLinks(root) {
    if (!root || !root.querySelectorAll) return;
    const anchors = root.querySelectorAll('a[href*="/audio"]');
    for (let i = 0; i < anchors.length; i++) {
      const a = anchors[i];
      if (!AUDIO_HREF_RE.test(a.getAttribute('href') || '')) continue;
      // строки старого интерфейса (data-testid="MusicTrackRow" / "MusicTrackCell" / …) уже обрабатывает scanNodes
      if (insideOldRow(a)) continue;
      const row = findRowForAnchor(a);
      if (!row || row === document.body || row === document.documentElement) continue;
      if (row.__vkmdBtn && row.__vkmdBtn.isConnected) continue;
      if (!rowHasTrackSigns(row)) continue;
      injectButtonNew(row);
    }
  }

  /* ---------- сканирование DOM ---------- */

  function scanNodes(root) {
    if (!root || !root.querySelectorAll) return;
    const nodes = root.querySelectorAll('[data-testid]');
    for (const r of nodes) {
      const tid = r.getAttribute('data-testid') || '';
      if (!ROW_RE.test(tid)) continue;
      const existing = r.__vkmdBtn && r.__vkmdBtn.isConnected ? r.__vkmdBtn : null;
      if (existing) {
        const bar = actionsMount(r);
        if (bar) {
          if (existing.parentElement !== bar || bar.lastElementChild !== existing) {
            existing.classList.add('vkmd-btn-flex', 'vkmd-btn-in-actions');
            bar.appendChild(existing);
          }
          continue;
        }
        const target = findMount(r);
        if (target.mount !== existing.parentElement || (target.before && existing.previousSibling !== target.before)) {
          if (target.before) target.mount.insertBefore(existing, target.before);
          else target.mount.appendChild(existing);
        }
        continue;
      }
      injectButton(r);
    }
  }

  function scanContainer(root) {
    if (!root || root.nodeType !== 1) return;
    let row = null;
    try { row = root.closest ? root.closest('[data-testid]') : null; } catch (e) { /* ignore */ }
    while (row && !ROW_RE.test(row.getAttribute('data-testid') || '')) row = row.parentElement;
    if (row && ROW_RE.test(row.getAttribute('data-testid') || '') && row.querySelector('[data-testid]')) {
      scanNodes(row);
    }
    scanNodes(root);
  }

  /* ---------- защита кнопки от hover-анимации VK ---------- */

  const hoverLog = [];

  function descEl(el) {
    if (!el || !el.tagName) return '?';
    const r = el.getBoundingClientRect ? el.getBoundingClientRect() : { left: 0, top: 0, width: 0, height: 0 };
    let z = '';
    try { z = window.getComputedStyle(el).zIndex; } catch (e) { /* ignore */ }
    return el.tagName.toLowerCase() + '.' + String(el.className || '').slice(0, 60).replace(/\s+/g, '.') +
      ' [' + Math.round(r.left) + ',' + Math.round(r.top) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height) + ']' +
      (z && z !== 'auto' ? ' z=' + z : '');
  }

  function pushHoverLog(entry) {
    try {
      hoverLog.push(entry);
      while (hoverLog.length > 6) hoverLog.shift();
      document.documentElement.setAttribute('data-vkmd-hover', JSON.stringify(hoverLog).slice(0, 2000));
    } catch (e) { /* ignore */ }
  }

  function findRowAncestor(el) {
    let cur = el;
    for (let i = 0; i < 25 && cur; i++) {
      if (cur.nodeType === 1) {
        if (cur.hasAttribute && cur.hasAttribute('data-vkmd-row')) return cur;
        if (ROW_RE.test(cur.getAttribute('data-testid') || '')) return cur;
      }
      cur = cur.parentElement;
    }
    return null;
  }

  // Панель действий, которую VK показывает при наведении на трек
  // (сниппет, редактировать, дизлайк, микс): контейнер с 2+ видимыми маленькими кнопками внутри строки.
  function collectHoverIcons(scope, row, rr, withSvg) {
    const rowBtn = row.__vkmdBtn;
    const sel = withSvg
      ? 'button, [role="button"], a, [tabindex], [aria-label], [title], svg'
      : 'button, [role="button"], a, [tabindex], [aria-label], [title]';
    const all = scope.querySelectorAll(sel);
    const cand = [];
    for (let i = 0; i < all.length; i++) {
      const el = all[i];
      if (el.classList && el.classList.contains('vkmd-btn')) continue;
      if (rowBtn && (el === rowBtn || rowBtn.contains(el) || el.contains(rowBtn))) continue;
      if (el.closest && el.closest('.vkmd-btn')) continue;
      const isSvg = el.tagName && el.tagName.toLowerCase() === 'svg';
      const r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
      if (!r || r.width < 12 || r.height < 12 || r.width > 48 || r.height > 48) continue;
      const cy = r.top + r.height / 2;
      const cx = r.left + r.width / 2;
      if (cy < rr.top - 6 || cy > rr.bottom + 6) continue;
      if (cx < rr.left - 8 || cx > rr.right + 8) continue;
      if (el.querySelector && el.querySelector('a[href*="/audio"]')) continue;
      if (!isSvg && el.tagName && el.tagName.toLowerCase() === 'a' && el.textContent.trim().length > 3) continue;
      let cs = null;
      try { cs = window.getComputedStyle(el); } catch (e) { /* ignore */ }
      if (cs && (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0)) continue;
      if (!withSvg) {
        // кнопка-иконка без текста/лейбла тоже подходит; отсекаем только явно длинный текст
        const txt = (el.textContent || '').trim();
        if (txt.length > 2 && el.querySelectorAll('svg').length === 0) continue;
      }
      cand.push(el);
    }
    return cand;
  }

  function findHoverActions(row) {
    const rr = row.getBoundingClientRect ? row.getBoundingClientRect() : null;
    if (!rr || !rr.width || !rr.height) return null;
    let scope = row, cand = [];
    for (let lvl = 0; lvl < 4 && scope; lvl++) {
      cand = collectHoverIcons(scope, row, rr, false);
      if (cand.length < 2) cand = collectHoverIcons(scope, row, rr, true);
      if (cand.length >= 2) break;
      scope = scope.parentElement;
    }
    if (cand.length < 2) return null;
    // панель действий — самый глубокий контейнер, внутри которого лежит >= 2 иконок
    let best = null, bestDepth = -1;
    for (let i = 0; i < cand.length; i++) {
      let p = cand[i].parentElement, d = 1;
      for (let k = 0; k < 8 && p && p !== scope.parentElement; k++, d++) {
        if (p === row || (row.parentElement && p === row.parentElement)) break;
        let cnt = 0;
        for (let j = 0; j < cand.length; j++) if (cand[j] !== p && p.contains(cand[j])) cnt++;
        if (cnt >= 2) {
          const pr = p.getBoundingClientRect ? p.getBoundingClientRect() : null;
          const small = !pr || !pr.height || pr.height <= rr.height + 24;
          const isIcon = p.matches && p.matches('button, [role="button"], svg');
          if (small && !isIcon && d > bestDepth) { best = p; bestDepth = d; }
          break;
        }
        p = p.parentElement;
      }
    }
    return best;
  }

  function mountRowButtonDefault(row, btn) {
    const target = findMountNew(row);
    btn.classList.remove('vkmd-btn-boost');
    btn.style.transform = '';
    if (target.flex) btn.classList.add('vkmd-btn-flex');
    else btn.classList.remove('vkmd-btn-flex');
    if (target.actions) btn.classList.add('vkmd-btn-in-actions');
    else btn.classList.remove('vkmd-btn-in-actions');
    if (target.before) {
      if (btn.parentElement !== target.mount || btn.nextSibling !== target.before) target.mount.insertBefore(btn, target.before);
    } else if (btn.parentElement !== target.mount || target.mount.lastElementChild !== btn) {
      target.mount.appendChild(btn);
    }
  }

  function resetRowButton(row) {
    const btn = row && row.__vkmdBtn;
    if (!btn) return;
    try { if (btn.matches(':hover')) return; } catch (e) { /* ignore */ }
    btn.style.transform = '';
    btn.classList.remove('vkmd-btn-boost');
  }

  function checkRowButton(row) {
    if (!row || !row.isConnected) return;
    let btn = row.__vkmdBtn;
    if (btn && !btn.isConnected) {
      if (btn.classList.contains('vkmd-btn-in-actions') && row.hasAttribute('data-vkmd-row')) {
        mountRowButtonDefault(row, btn);
      }
    }
    if (!btn || !btn.isConnected) {
      // VK перерисовал строку при наведении и выкинул нашу кнопку — вставляем заново
      if (row.hasAttribute('data-vkmd-row')) injectButtonNew(row);
      else injectButton(row);
      btn = row.__vkmdBtn;
      if (!btn) return;
    }
    // Панель действий VK (audiorow-actions) появляется при наведении на строку:
    // как только она есть — кнопка сразу переезжает внутрь неё, к иконкам VK.
    const barNow = actionsMount(row);
    if (barNow) {
      if (btn.parentElement !== barNow || barNow.lastElementChild !== btn) {
        btn.classList.remove('vkmd-btn-boost');
        btn.style.transform = '';
        btn.classList.add('vkmd-btn-flex', 'vkmd-btn-in-actions');
        barNow.appendChild(btn);
        pushHoverLog({ t: Date.now(), moved: 'bar', bar: descEl(barNow) });
      }
      return;
    }
    // Новая SPA: панель действий VK — постоянное место кнопки.
    // Если VK перерисовал панель и выкинул кнопку — сразу возвращаем её внутрь панели.
    if (row.hasAttribute('data-vkmd-row')) {
      const target = findMountNew(row);
      if (target.actions && btn.parentElement !== target.mount) {
        mountRowButtonDefault(row, btn);
        pushHoverLog({ t: Date.now(), moved: 'actions-panel', mount: descEl(target.mount) });
        return;
      }
      if (target.actions) return;
    }
    // Универсально: панель действий, появившаяся при наведении (без data-testid),
    // ищем по геометрии — группа мелких иконок в пределах строки.
    const actions = findHoverActions(row);
    if (actions) {
      if (btn.parentElement !== actions || actions.lastElementChild !== btn) {
        btn.style.transform = '';
        btn.classList.remove('vkmd-btn-boost');
        btn.classList.add('vkmd-btn-flex');
        btn.classList.add('vkmd-btn-in-actions');
        actions.appendChild(btn);
        pushHoverLog({ t: Date.now(), moved: 'actions', actions: descEl(actions) });
      }
      return;
    }
    if (btn.classList.contains('vkmd-btn-in-actions')) {
      if (row.hasAttribute('data-vkmd-row')) { mountRowButtonDefault(row, btn); return; }
      btn.classList.remove('vkmd-btn-in-actions');
    }
    if (!document.elementsFromPoint) return;
    // держим кнопку последним элементом flex-строки, чтобы hover-слой VK её не перекрывал
    if (btn.parentElement === row && row.lastElementChild !== btn) row.appendChild(btn);

    const r = btn.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const stack = document.elementsFromPoint(cx, cy);
    const hitsBtn = stack.some(function (el) { return el === btn || btn.contains(el); });
    if (hitsBtn) { btn.style.transform = ''; return; }

    const blocker = stack[0];
    const entry = {
      t: Date.now(),
      path: location.pathname.slice(0, 40),
      hit: false,
      stack: stack.slice(0, 4).map(descEl)
    };
    if (!blocker) { pushHoverLog(entry); return; }
    const br = blocker.getBoundingClientRect();
    const ancestorBlock = blocker.contains(btn) || blocker === row;
    if (!ancestorBlock) {
      const overlap = Math.round(r.right - br.left + 10);
      if (overlap > 0 && overlap <= 220) {
        btn.style.transform = 'translateX(-' + overlap + 'px)';
        btn.classList.add('vkmd-btn-boost');
        entry.shift = overlap;
        setTimeout(function () {
          if (!btn.isConnected) return;
          const r2 = btn.getBoundingClientRect();
          const st2 = document.elementsFromPoint(r2.left + r2.width / 2, r2.top + r2.height / 2);
          pushHoverLog({ t: Date.now(), after: true, hit: st2.some(function (el) { return el === btn || btn.contains(el); }), stack: st2.slice(0, 3).map(descEl) });
        }, 80);
      } else {
        btn.classList.add('vkmd-btn-boost');
        entry.boost = true;
      }
    } else {
      btn.classList.add('vkmd-btn-boost');
      entry.boost = true;
    }
    entry.blocker = descEl(blocker);
    pushHoverLog(entry);
  }

  let hoverRow = null;

  function scheduleChecks(row) {
    hoverRow = row;
    [60, 200, 450, 900, 1500, 2400].forEach(function (delay) {
      setTimeout(function () { if (hoverRow === row && row.isConnected) checkRowButton(row); }, delay);
    });
  }

  function installHoverGuard() {
    let lastMoveCheck = 0;
    document.addEventListener('pointerover', function (e) {
      const row = findRowAncestor(e.target);
      if (row) scheduleChecks(row);
    }, true);
    document.addEventListener('pointermove', function (e) {
      const now = Date.now();
      if (now - lastMoveCheck < 180) return;
      lastMoveCheck = now;
      const row = findRowAncestor(e.target);
      if (row) { hoverRow = row; checkRowButton(row); }
    }, true);
    document.addEventListener('pointerout', function (e) {
      const row = findRowAncestor(e.target);
      if (!row) return;
      const to = e.relatedTarget;
      if (to && row.contains(to)) return;
      if (hoverRow === row) hoverRow = null;
      setTimeout(function () {
        let still = false;
        try { still = row.matches(':hover'); } catch (err) { still = false; }
        if (!still) resetRowButton(row);
      }, 140);
    }, true);
  }

  function init() {
    const body = document.body || document.documentElement;
    scanNodes(body);
    scanAudioLinks(body);
    scanMessageAudios(body);
    installHoverGuard();

    setInterval(function () {
      const b = document.body || document.documentElement;
      scanNodes(b);
      scanAudioLinks(b);
      scanMessageAudios(b);
    }, 1500);

    try {
      new MutationObserver(function (muts) {
        for (const mm of muts) {
          const nodes = mm.addedNodes;
          for (let j = 0; j < nodes.length; j++) {
            if (nodes[j] && nodes[j].nodeType === 1) {
              scanContainer(nodes[j]);
              scanAudioLinks(nodes[j]);
              scanMessageAudios(nodes[j]);
            }
          }
          if (mm.type === 'childList' && mm.removedNodes && mm.removedNodes.length) {
            for (const rn of mm.removedNodes) {
              if (rn && rn.nodeType === 1 &&
                  ((rn.getAttribute && rn.getAttribute('data-testid') === 'audiorow-actions') ||
                   (rn.querySelector && (rn.querySelector('[data-testid="audiorow-actions"]') || rn.querySelector('.vkmd-btn'))))) {
                scanNodes(document.body || document.documentElement);
                break;
              }
            }
          }
        }
      }).observe(document.documentElement, { childList: true, subtree: true });
    } catch (e) { /* ignore */ }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
