# VK Music Downloader

Расширение для Chrome / Edge (Manifest V3), которое добавляет кнопку со стрелкой вниз
рядом с каждым треком на страницах музыки VK (vk.com, vk.ru) и скачивает трек в MP3.

## Установка

Готовый архив расширения: [Releases](https://github.com/keklole/vk-music-downloader/releases) (`vk-music-downloader-1.0.2.zip` / `.rar` — распаковать и загрузить папку как распакованное расширение).

```
git clone https://github.com/keklole/vk-music-downloader.git
```

1. Откройте в браузере `chrome://extensions` (или `edge://extensions`).
2. Включите «Режим разработчика» (переключатель справа сверху).
3. Нажмите «Загрузить распакованное расширение» и выберите папку `vk-music-downloader`
   (ту, куда склонировали репозиторий).
4. Откройте или обновите https://vk.ru/audio — справа у каждого трека появится
   иконка скачивания (под длительностью).

## Как работает

- `src/content.js` — content script: находит строки треков двумя способами:
  по `data-testid` (`MusicTrackRow`, `MusicTrackCell/Row/Item`, `PodcastEpisode*`,
  `MusicAudio_TrackBlock`, `AudioLayer_PlaybackQueue_*`) и в новом интерфейсе VK Музыки
  (hash-классы, без testid) — по ссылкам `a[href="/audio{owner}_{id}[_{key}]"]` с подъёмом
  до контейнера строки (`aria-disabled`). Вставляет кнопку в правую часть строки (flex или
  рядом с длительностью), при клике запрашивает ссылку и запускает загрузку.
- `src/page.js` — скрипт в MAIN-мире: достаёт объект `apiAudio` из React-дерева строки
  (обход `__reactFiber` до 40 уровней + универсальный поиск по props), а если новых полей
  нет — берёт id/название/исполнителя из ссылки и текста строки; декодирует ссылку вида
  `audio_api_unavailable`, при необходимости запрашивает `al_audio.php?act=reload_audios`.
- `src/decoder.js` — декодер обфусцированных ссылок VK.
- `src/hls.js` — независимый конвейер: прямой файл / HLS (master → variant → сегменты,
  AES-128-CBC, MPEG-TS demux, fMP4), определение формата (`.mp3`, `.aac`, `.m4a`).
- `src/background.js` — service worker: запасной fetch через `credentials: 'omit'`
  для обхода CORS, лимит 200 МБ, только http/https.

Аудио-ссылки VK (`*.vkuseraudio.ru`) сейчас отдаются как прямые MP3 по подписанным URL
без требования cookies, поэтому обычно загрузка идёт напрямую из content script.

## Проверка

```
npm test              # юнит-тесты (декодер, HLS-конвейер) + интеграционный тест в jsdom
npm run test:browser  # настоящий Edge (headless): ставит unpacked-расширение, открывает vk.ru/audio,
                      # кликает кнопку и проверяет скачанный файл (нужен ffmpeg для фикстур)
```

## Ограничения

- VK периодически меняет вёрстку и внутренние идентификаторы (`data-testid`) — при
  поломке обновите `ROW_RE` в `src/content.js` и пути к `apiAudio` в `src/page.js`.
- Если VK начнёт снова отдавать HLS с ключами — конвейер `src/hls.js` уже поддерживает
  AES-128 и TS/fMP4.
- Скачивание доступно для треков, которые VK отдаёт в вашем аккаунте (платные/ограниченные
  треки могут не иметь файла).
