/*
 * VK Music Downloader — HLS-конвейер: m3u8 → сегменты (AES-128-CBC) →
 * сборка (MPEG-TS demux / fMP4 / сырой MP3) → готовые байты файла.
 * Не зависит от DOM: сеть передаётся снаружи как fetchBytes(url).
 */
(function (g) {
  'use strict';
  const NS = (g.VKMD = g.VKMD || {});

  /* ------------------------------ m3u8 ------------------------------ */

  function parseAttrs(str) {
    const out = {};
    const re = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/g;
    let m;
    while ((m = re.exec(str))) out[m[1]] = m[2].replace(/^"|"$/g, '');
    return out;
  }

  function parsePlaylist(text) {
    const lines = String(text || '').split(/\r?\n/);
    const variants = [];
    const segments = [];
    let type = 'media';
    let mediaSequence = 0;
    let mapUri = null;
    let curKey = null;
    let pendingVariant = null;
    let pendingSeg = null;

    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      if (line.charAt(0) === '#') {
        if (line.indexOf('#EXT-X-KEY') === 0) {
          const a = parseAttrs(line.slice(10));
          curKey = a.METHOD === 'AES-128' ? { method: 'AES-128', uri: a.URI || null, iv: a.IV || null } : null;
        } else if (line.indexOf('#EXT-X-MAP') === 0) {
          const a = parseAttrs(line.slice(10));
          if (a.URI) mapUri = a.URI;
        } else if (line.indexOf('#EXT-X-MEDIA-SEQUENCE') === 0) {
          mediaSequence = parseInt(line.slice(22), 10) || 0;
        } else if (line.indexOf('#EXT-X-STREAM-INF') === 0) {
          const a = parseAttrs(line.slice(18));
          type = 'master';
          pendingVariant = { bandwidth: +(a.BANDWIDTH || 0), codecs: a.CODECS || '', uri: null };
          variants.push(pendingVariant);
        } else if (line.indexOf('#EXTINF') === 0) {
          const dur = parseFloat(line.slice(8)) || 0;
          pendingSeg = { duration: dur, uri: null, key: curKey };
          segments.push(pendingSeg);
        }
        continue;
      }
      if (pendingVariant && !pendingVariant.uri) {
        pendingVariant.uri = line;
        pendingVariant = null;
      } else if (pendingSeg) {
        pendingSeg.uri = line;
        pendingSeg = null;
      } else if (type === 'media') {
        segments.push({ duration: 0, uri: line, key: curKey });
      }
    }
    return { type, variants, segments, mapUri, mediaSequence };
  }

  function resolveUri(base, uri) {
    if (/^https?:\/\//i.test(uri)) return uri;
    try { return new URL(uri, base).href; } catch (e) { return base.replace(/[^/]*$/, '') + uri; }
  }

  function pickVariant(variants) {
    if (!variants || !variants.length) return null;
    return variants.slice().sort((a, b) => (b.bandwidth || 0) - (a.bandwidth || 0))[0];
  }

  /* ------------------------------ AES-128 ------------------------------ */

  function makeIv(seq) {
    const iv = new Uint8Array(16);
    const s = seq >>> 0;
    iv[12] = (s >>> 24) & 0xff;
    iv[13] = (s >>> 16) & 0xff;
    iv[14] = (s >>> 8) & 0xff;
    iv[15] = s & 0xff;
    return iv;
  }

  function hexIv(hex) {
    let h = String(hex || '').replace(/^0x/i, '');
    h = h.padStart(32, '0').slice(-32);
    const out = new Uint8Array(16);
    for (let i = 0; i < 16; i++) out[i] = parseInt(h.substr(i * 2, 2), 16) || 0;
    return out;
  }

  async function decryptAes128Cbc(cipher, keyBytes, ivBytes) {
    const st = g.crypto && g.crypto.subtle;
    if (!st) throw new Error('crypto.subtle недоступен');
    const key = await st.importKey('raw', keyBytes, { name: 'AES-CBC' }, false, ['decrypt']);
    const pt = await st.decrypt({ name: 'AES-CBC', iv: ivBytes }, key, cipher);
    return new Uint8Array(pt);
  }

  /* ------------------------------ MPEG-TS ------------------------------ */

  const TS_PKT = 188;

  function isTs(bytes) {
    if (!bytes || bytes.length < TS_PKT || bytes[0] !== 0x47) return false;
    return bytes.length >= TS_PKT * 2 ? bytes[TS_PKT] === 0x47 : true;
  }

  function demuxTs(bytes) {
    const pmtPids = [];
    const chunks = [];
    let audioPid = -1;
    let streamType = null;
    let total = 0;
    let inPes = false;
    let pesDataLen = -1;
    let pesConsumed = 0;

    for (let off = 0; off + TS_PKT <= bytes.length; off += TS_PKT) {
      if (bytes[off] !== 0x47) continue;
      const b1 = bytes[off + 1];
      const b3 = bytes[off + 3];
      const pid = ((b1 & 0x1f) << 8) | bytes[off + 2];
      const pusi = (b1 & 0x40) !== 0;
      const afc = (b3 >> 4) & 3;
      if (afc === 0 || afc === 2) continue;
      let p = off + 4;
      if (afc === 3) p += 1 + bytes[p];
      if (p >= off + TS_PKT) continue;
      const payloadStart = p;
      const payloadEnd = off + TS_PKT;

      if (pid === 0 && pusi) {
        const pos = payloadStart + 1 + bytes[payloadStart];
        if (pos + 8 <= payloadEnd) {
          const seclen = ((bytes[pos + 1] & 0x0f) << 8) | bytes[pos + 2];
          const entryStart = pos + 8;
          const entryEnd = Math.min(payloadStart + 1 + 3 + seclen - 4, payloadEnd - 4);
          for (let i = entryStart; i + 4 <= entryEnd; i += 4) {
            const program = (bytes[i] << 8) | bytes[i + 1];
            const ppid = ((bytes[i + 2] & 0x1f) << 8) | bytes[i + 3];
            if (program !== 0 && pmtPids.indexOf(ppid) === -1) pmtPids.push(ppid);
          }
        }
        continue;
      }

      if (pmtPids.indexOf(pid) !== -1 && pusi) {
        const pos = payloadStart + 1 + bytes[payloadStart];
        if (pos + 12 <= payloadEnd) {
          const seclen = ((bytes[pos + 1] & 0x0f) << 8) | bytes[pos + 2];
          const progInfoLen = ((bytes[pos + 10] & 0x0f) << 8) | bytes[pos + 11];
          const sStart = pos + 12 + progInfoLen;
          const sEnd = Math.min(payloadStart + 1 + 3 + seclen - 4, payloadEnd - 4);
          for (let i = sStart; i + 5 <= sEnd;) {
            const st = bytes[i];
            const spid = ((bytes[i + 1] & 0x1f) << 8) | bytes[i + 2];
            const esLen = ((bytes[i + 3] & 0x0f) << 8) | bytes[i + 4];
            if (audioPid < 0 && (st === 0x03 || st === 0x0f || st === 0x11)) {
              audioPid = spid;
              streamType = st;
            }
            i += 5 + esLen;
          }
        }
        continue;
      }

      if (audioPid >= 0 && pid === audioPid) {
        if (pusi) {
          inPes = false;
          const p2 = payloadStart;
          if (bytes[p2] === 0x00 && bytes[p2 + 1] === 0x00 && bytes[p2 + 2] === 0x01) {
            const sid = bytes[p2 + 3];
            if (sid >= 0xc0 && sid <= 0xdf) {
              const pesLen = (bytes[p2 + 4] << 8) | bytes[p2 + 5];
              const hdrLen = bytes[p2 + 8] || 0;
              const dataStart = p2 + 9 + hdrLen;
              if (dataStart <= payloadEnd) {
                pesDataLen = pesLen > 0 ? pesLen - 3 - hdrLen : -1;
                inPes = true;
                pesConsumed = 0;
                const avail = payloadEnd - dataStart;
                const take = pesDataLen >= 0 ? Math.min(avail, pesDataLen) : avail;
                if (take > 0) {
                  chunks.push(bytes.subarray(dataStart, dataStart + take));
                  total += take;
                  pesConsumed += take;
                }
              }
            }
          }
        } else if (inPes) {
          let take = payloadEnd - payloadStart;
          if (pesDataLen >= 0) take = Math.min(take, pesDataLen - pesConsumed);
          if (take > 0) {
            chunks.push(bytes.subarray(payloadStart, payloadStart + take));
            total += take;
            pesConsumed += take;
          }
        }
      }
    }

    const es = new Uint8Array(total);
    let o = 0;
    for (const c of chunks) { es.set(c, o); o += c.length; }
    return { es, streamType, pid: audioPid >= 0 ? audioPid : null };
  }

  /* ------------------------------ сборка ------------------------------ */

  function isMp3Header(b0, b1) {
    if (b0 !== 0xff || (b1 & 0xe0) !== 0xe0) return false;
    const ver = (b1 >> 3) & 0x03;
    const layer = (b1 >> 1) & 0x03;
    return ver !== 1 && layer !== 0;
  }

  function isAdtsHeader(b0, b1) {
    if (b0 !== 0xff || (b1 & 0xf0) !== 0xf0) return false;
    return ((b1 >> 1) & 0x03) === 0;
  }

  function classifyEs(bytes) {
    const limit = Math.min(bytes.length - 1, 65536);
    for (let i = 0; i < limit; i++) {
      if (bytes[i] !== 0xff) continue;
      if (isMp3Header(bytes[i], bytes[i + 1])) return 'mp3';
      if (isAdtsHeader(bytes[i], bytes[i + 1])) return 'aac';
    }
    return 'unknown';
  }

  function assembleRaw(all) {
    if (all.length >= 8 && all[4] === 0x66 && all[5] === 0x74 && all[6] === 0x79 && all[7] === 0x70) {
      return { bytes: all, ext: '.m4a', codec: 'aac', container: 'mp4' };
    }
    if (isTs(all)) {
      const d = demuxTs(all);
      if (d.es && d.es.length) {
        const c = classifyEs(d.es);
        if (c === 'mp3') return { bytes: d.es, ext: '.mp3', codec: 'mp3', container: 'ts' };
        if (c === 'aac') return { bytes: d.es, ext: '.aac', codec: 'aac', container: 'ts' };
      }
      return { bytes: all, ext: '.ts', codec: 'unknown', container: 'ts' };
    }
    const c = classifyEs(all);
    if (c === 'aac') return { bytes: all, ext: '.aac', codec: 'aac', container: 'raw' };
    return { bytes: all, ext: '.mp3', codec: c === 'mp3' ? 'mp3' : 'unknown', container: 'raw' };
  }

  function assembleSegments(segments, mapBytes) {
    let total = mapBytes ? mapBytes.length : 0;
    for (const s of segments) total += s.length;
    const all = new Uint8Array(total);
    let o = 0;
    if (mapBytes) { all.set(mapBytes, o); o += mapBytes.length; }
    for (const s of segments) { all.set(s, o); o += s.length; }
    return assembleRaw(all);
  }

  /* ------------------------------ конвейер ------------------------------ */

  function bytesToText(bytes) {
    return new TextDecoder('utf-8').decode(bytes);
  }

  function isPlaylistBytes(bytes) {
    let head = '';
    for (let i = 0; i < bytes.length && i < 16; i++) head += String.fromCharCode(bytes[i]);
    return /^\uFEFF?\s*#EXTM3U/.test(head);
  }

  async function fetchWithRetry(fetchBytes, url, retries) {
    let err;
    for (let a = 0; a <= retries; a++) {
      try { return await fetchBytes(url); } catch (e) { err = e; }
    }
    throw err;
  }

  const CONCURRENCY = 3;

  async function runPipeline(url, fetchBytes, onProgress) {
    const progress = typeof onProgress === 'function' ? onProgress : () => {};
    progress(0.02, 'Получаю поток…');
    let raw = await fetchBytes(url);
    if (!isPlaylistBytes(raw)) {
      const res = assembleRaw(raw);
      progress(1, 'Готово');
      return res;
    }

    let playlistUrl = url;
    let pl = parsePlaylist(bytesToText(raw));
    if (pl.type === 'master') {
      const v = pickVariant(pl.variants);
      if (!v || !v.uri) throw new Error('в плейлисте нет доступных вариантов');
      playlistUrl = resolveUri(playlistUrl, v.uri);
      raw = await fetchBytes(playlistUrl);
      pl = parsePlaylist(bytesToText(raw));
    }

    const segments = pl.segments.filter((s) => s.uri);
    if (!segments.length) throw new Error('в плейлисте нет сегментов');

    let mapBytes = null;
    if (pl.mapUri) mapBytes = await fetchBytes(resolveUri(playlistUrl, pl.mapUri));

    const keyCache = new Map();
    function getKey(keyUrl) {
      let p = keyCache.get(keyUrl);
      if (!p) {
        p = (async () => {
          const b = await fetchWithRetry(fetchBytes, keyUrl, 1);
          if (b.length !== 16) throw new Error('некорректный ключ шифрования (' + b.length + ' байт)');
          return b;
        })();
        keyCache.set(keyUrl, p);
        p.catch(() => keyCache.delete(keyUrl));
      }
      return p;
    }

    const results = new Array(segments.length);
    let next = 0;
    let done = 0;
    let failure = null;

    async function worker() {
      while (!failure) {
        const i = next++;
        if (i >= segments.length) return;
        const seg = segments[i];
        try {
          let b = await fetchWithRetry(fetchBytes, resolveUri(playlistUrl, seg.uri), 1);
          if (seg.key && seg.key.method === 'AES-128' && seg.key.uri) {
            const key = await getKey(resolveUri(playlistUrl, seg.key.uri));
            const iv = seg.key.iv ? hexIv(seg.key.iv) : makeIv(pl.mediaSequence + i);
            b = await decryptAes128Cbc(b, key, iv);
          }
          results[i] = b;
          done++;
          progress(0.05 + 0.9 * (done / segments.length), `Сегмент ${done}/${segments.length}`);
        } catch (e) {
          failure = e;
        }
      }
    }

    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, segments.length) }, worker));
    if (failure) throw failure;

    const out = assembleSegments(results, mapBytes);
    if (!out.bytes || !out.bytes.length) throw new Error('получился пустой файл');
    progress(1, 'Готово');
    return out;
  }

  /* ------------------------------ имя файла ------------------------------ */

  function sanitizeName(raw, fallback) {
    let s = String(raw == null ? '' : raw);
    s = s.replace(/&#([0-9]{1,6});/g, (_, n) => String.fromCharCode(+n))
      .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, ' ');
    s = s.replace(/[\/\\:*?"<>|~]+/g, ' ')
      .replace(/[\u0000-\u001f\u007f]+/g, ' ')
      .replace(/[_\s]+/g, ' ')
      .trim()
      .replace(/[\s.]+$/g, '');
    if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(s)) s = '_' + s;
    return (s || fallback || 'vk-track').slice(0, 140);
  }

  Object.assign(NS, {
    parsePlaylist,
    resolveUri,
    pickVariant,
    makeIv,
    hexIv,
    decryptAes128Cbc,
    isTs,
    demuxTs,
    classifyEs,
    assembleRaw,
    assembleSegments,
    isPlaylistBytes,
    bytesToText,
    runPipeline,
    sanitizeName
  });
})(typeof globalThis !== 'undefined' ? globalThis : window);
