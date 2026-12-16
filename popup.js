/*
 * Popup расширения: показывает статус на текущей вкладке и собирает диагностику —
 * что видит content script (жив ли он, сколько строк распознал) и что сейчас в DOM
 * страницы (data-testid, похожие на треки элементы, длительности).
 */

/* Эта функция исполняется В САМОЙ ВКЛАДКЕ через chrome.scripting.executeScript,
 * поэтому должна быть самодостаточной (без замыканий на внешние переменные). */
function collectDiag() {
  const counts = {};
  const els = document.querySelectorAll('[data-testid]');
  for (const el of els) {
    const k = el.getAttribute('data-testid') || '';
    counts[k] = (counts[k] || 0) + 1;
  }
  const testids = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 80);

  const candidates = [];
  const seen = new Set();
  for (const el of els) {
    const t = el.getAttribute('data-testid') || '';
    if (!/track|audio|music|song|row|playlist/i.test(t)) continue;
    if (seen.has(t)) continue;
    seen.add(t);
    candidates.push({
      testid: t,
      tag: el.tagName,
      text: String(el.innerText || '').replace(/\s+/g, ' ').slice(0, 90),
      html: el.outerHTML.slice(0, 1000)
    });
    if (candidates.length >= 5) break;
  }

  // Элементы, похожие на длительность трека (мм:сс) — по ним ищем строки, даже если testid другие.
  const durations = [];
  const durSeen = new Set();
  const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
  let node;
  let guard = 0;
  while ((node = walker.nextNode()) && guard++ < 20000) {
    const txt = String(node.nodeValue || '').trim();
    if (!/^\d{1,2}:\d{2}$/.test(txt)) continue;
    const host = node.parentElement;
    if (!host) continue;
    let anc = host;
    for (let i = 0; i < 7 && anc.parentElement; i++) {
      anc = anc.parentElement;
      const rect = anc.getBoundingClientRect();
      if (rect.height >= 28 && rect.height <= 120 && rect.width >= 200) break;
    }
    const sig = host.tagName + '|' + (host.className || '') + '|' + txt;
    if (durSeen.has(sig)) continue;
    durSeen.add(sig);
    durations.push({
      duration: txt,
      hostTag: host.tagName,
      hostClass: String(host.className || '').slice(0, 80),
      hostTestid: host.getAttribute('data-testid'),
      ancestorHtml: anc.outerHTML.slice(0, 1600)
    });
    if (durations.length >= 4) break;
  }

  const aria = [];
  for (const el of document.querySelectorAll('[aria-label]')) {
    const l = el.getAttribute('aria-label');
    if (l && aria.indexOf(l) === -1) aria.push(l);
    if (aria.length >= 25) break;
  }

  // Строки треков новой SPA: ссылки /audio{owner}_{id}[_{key}] и их контейнеры
  const AR = /\/audio(-?\d+)_(\d+)(?:_([0-9a-fA-F]+))?\/?(?:$|[?#])/;
  const audioAnchors = [];
  for (const a of document.querySelectorAll('a[href*="/audio"]')) {
    if (AR.test(a.getAttribute('href') || '')) audioAnchors.push(a);
  }
  const audioRows = [];
  const rowSeen = new Set();
  for (const a of audioAnchors) {
    if (audioRows.length >= 3) break;
    let row = a.parentElement || a;
    let cur = row;
    for (let i = 0; i < 15; i++) {
      const p = cur.parentElement;
      if (!p || p === document.body || p === document.documentElement) break;
      let cnt = 0;
      for (const l of p.querySelectorAll('a[href*="/audio"]')) if (AR.test(l.getAttribute('href') || '')) cnt++;
      if (cnt > 1) break;
      const r = p.getBoundingClientRect();
      if (r.height > 150) break;
      row = p;
      if (p.hasAttribute && p.hasAttribute('aria-disabled')) break;
      cur = p;
    }
    if (rowSeen.has(row)) continue;
    rowSeen.add(row);
    const cs = getComputedStyle(row);
    audioRows.push({
      href: a.getAttribute('href'),
      rowClass: String(row.className || '').slice(0, 120),
      ariaDisabled: row.getAttribute('aria-disabled'),
      display: cs.display,
      flexDirection: cs.flexDirection,
      rowHeight: Math.round(row.getBoundingClientRect().height),
      rowWidth: Math.round(row.getBoundingClientRect().width),
      children: Array.from(row.children).map((ch) => ({
        tag: ch.tagName,
        cls: String(ch.className || '').slice(0, 80),
        w: Math.round(ch.getBoundingClientRect().width),
        h: Math.round(ch.getBoundingClientRect().height),
        text: String(ch.innerText || '').replace(/\s+/g, ' ').slice(0, 70)
      })),
      html: row.outerHTML.slice(0, 6000)
    });
  }

  return {
    url: location.href,
    title: document.title,
    vkmdButtons: document.querySelectorAll('.vkmd-btn').length,
    totalTestidNodes: els.length,
    audioAnchorCount: audioAnchors.length,
    audioRows: audioRows,
    testids: testids,
    candidates: candidates,
    durations: durations,
    ariaLabels: aria,
    bodyText: String((document.body && document.body.innerText) || '').slice(0, 300)
  };
}

const $ = (id) => document.getElementById(id);

function setStatus(lines) {
  const el = $('status');
  el.textContent = '';
  for (const ln of lines) {
    const div = document.createElement('div');
    div.textContent = ln.text;
    if (ln.cls) div.className = ln.cls;
    el.appendChild(div);
  }
}

async function run() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.id) {
    setStatus([{ text: 'Нет активной вкладки.', cls: 'st-bad' }]);
    return;
  }

  let cs = null;
  let csErr = '';
  try {
    cs = await chrome.tabs.sendMessage(tab.id, { type: 'vkmd:diag' });
  } catch (e) {
    csErr = (e && e.message) || String(e);
  }

  let dom = null;
  let domErr = '';
  try {
    const res = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: collectDiag });
    dom = res && res[0] && res[0].result;
  } catch (e) {
    domErr = (e && e.message) || String(e);
  }

  const lines = [];
  const host = (() => { try { return new URL(tab.url).host + new URL(tab.url).pathname.slice(0, 60); } catch (e) { return tab.url || ''; } })();
  lines.push({ text: 'Страница: ' + host });

  if (cs && cs.ok) {
    lines.push({ text: 'Content script: работает; строк по testid ' + cs.rows + ', строк новой SPA ' + (cs.newRows || 0) + ', вложений в сообщениях ' + (cs.msgCards || 0) + ', кнопок ' + cs.buttons, cls: (cs.rows + (cs.newRows || 0) + (cs.msgCards || 0)) > 0 ? 'st-ok' : 'st-bad' });
    lines.push({ text: 'Ссылок на треки на странице: ' + (cs.audioAnchors === undefined ? '?' : cs.audioAnchors) + '; модули ' + (cs.hasPipeline ? 'ок' : 'НЕ загружены') + '; мост page.js: ' + (cs.pageBridge ? 'ок' : 'НЕ отвечает'), cls: cs.hasPipeline && cs.pageBridge ? 'st-ok' : 'st-bad' });
  } else {
    lines.push({ text: 'Content script: НЕ отвечает' + (csErr ? ' (' + csErr + ')' : ''), cls: 'st-bad' });
  }
  if (dom) {
    lines.push({ text: 'DOM: узлов с data-testid ' + dom.totalTestidNodes + ', кнопок .vkmd-btn ' + dom.vkmdButtons + ', элементов с длительностью ' + dom.durations.length });
  } else {
    lines.push({ text: 'DOM: не удалось прочитать' + (domErr ? ' (' + domErr + ')' : ''), cls: 'st-bad' });
  }
  setStatus(lines);

  const diag = {
    url: tab.url,
    cs: cs || { error: csErr },
    dom: dom || { error: domErr }
  };
  $('out').value = JSON.stringify(diag, null, 1);

  $('copy').addEventListener('click', async () => {
    const text = $('out').value;
    try {
      await navigator.clipboard.writeText(text);
      $('copyMsg').textContent = 'скопировано';
    } catch (e) {
      $('out').select();
      document.execCommand('copy');
      $('copyMsg').textContent = 'скопировано';
    }
    setTimeout(() => { $('copyMsg').textContent = ''; }, 2500);
  });
}

run().catch((e) => {
  setStatus([{ text: 'Ошибка диагностики: ' + ((e && e.message) || e), cls: 'st-bad' }]);
});
