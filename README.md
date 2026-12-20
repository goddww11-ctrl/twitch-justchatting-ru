# twitch-justchatting-ru

Отдельный сервис: берёт **топ русских клипов из категории Just Chatting на Twitch за последние 7 дней**, обрабатывает их под **YouTube Shorts** и загружает на YouTube.

## Что делает

1. `src/twitch.mjs` получает топ клипов через публичный Twitch GQL (без Twitch API ключей):
   - категория: `TWITCH_CATEGORY` (по умолчанию `Just Chatting`)
   - язык: `TWITCH_LANGUAGE` (по умолчанию `RU`)
   - период: `LOOKBACK_DAYS` (`7` = неделя, `30` = месяц)
2. `src/download.mjs` скачивает клип через `yt-dlp`.
3. `src/process.mjs` обрабатывает видео под Shorts через `ffmpeg` (9:16, обрезка, loudnorm, watermark/опции).
4. `src/youtube.mjs` загружает видео (и thumbnail, если есть права).
5. `src/state.mjs` сохраняет state локально (`data/state.json`) или в Object Storage (S3), чтобы не заливать повторы.

## Локальный запуск

```powershell
cd twitch-justchatting-ru
npm install
Copy-Item .env.example .env
# заполните .env
npm run auth:youtube   # получить YOUTUBE_REFRESH_TOKEN для нужного YouTube-канала
npm run dry-run        # показать клипы без загрузки
npm run start          # скачать/обработать/загрузить
```

Важно: перед `npm run auth:youtube` войдите в Google-аккаунт канала, куда нужно заливать (например `@zavoztw`).

## Настройки (важные)

- `YOUTUBE_PRIVACY_STATUS=public|private|unlisted` — режим публикации.
- `CAPTIONS=false` — верхние плашки с названием/автором выключены.
- `MUTE_AUDIO=false` — по умолчанию звук оставляем (в т.ч. речь).
- `MUTE_AUDIO=true` — полностью убрать весь звук (и музыку, и речь). Использовать только как ручной fallback.
- `FORCE_CLIP_IDS=...` — принудительно перезалить конкретные клипы (ID через запятую/пробел), даже если они уже есть в state.

## Деплой в Yandex Cloud: Serverless Container + Timer (раз в день)

Я подготовил проект под контейнер:
- `Dockerfile` (Node 20 + `ffmpeg` + `yt-dlp`)
- `server.mjs` (HTTP запуск/health)
- `.dockerignore`

### 1) Подготовьте ресурсы в Yandex Cloud

- Object Storage bucket (приватный) для `state.json`
- Service account с правами на bucket (минимально чтение/запись объектов)
- Статический S3-ключ для service account
- Container Registry

### 2) Соберите и загрузите образ

На машине, где установлены Docker и `yc`:

```powershell
cd "C:\Users\lalak\Documents\Проект по умолчанию\twitch-justchatting-ru"
yc container registry configure-docker
docker build -t cr.yandex/<REGISTRY_ID>/twitch-justchatting-ru:latest .
docker push cr.yandex/<REGISTRY_ID>/twitch-justchatting-ru:latest
```

### 3) Создайте Serverless Container

Рекомендуемые параметры:
- Порт: `8080`
- Память: `1024-2048 MB`
- Таймаут: `600 s`
- Concurrency: `1`

Переменные окружения (секреты задавайте в настройках контейнера/Lockbox, не в git):

```env
TWITCH_SOURCE_MODE=category
TWITCH_CATEGORY=Just Chatting
TWITCH_LANGUAGE=RU
LOOKBACK_DAYS=7
CLIP_COUNT=5

YOUTUBE_CLIENT_ID=...
YOUTUBE_CLIENT_SECRET=...
YOUTUBE_REFRESH_TOKEN=...
YOUTUBE_PRIVACY_STATUS=public

CAPTIONS=false
MUTE_AUDIO=false
PROCESS_VIDEO=true
MAKE_THUMBNAIL=true

YTDLP_PATH=yt-dlp
FFMPEG_PATH=ffmpeg
FFPROBE_PATH=ffprobe
TMP_DIR=/tmp/twitch-justchatting-ru

YCF_STATE_BUCKET=<bucket_name>
YCF_STATE_KEY=twitch-justchatting-ru/state.json
YC_S3_ENDPOINT=https://storage.yandexcloud.net
YC_S3_REGION=ru-central1
YC_S3_ACCESS_KEY_ID=...
YC_S3_SECRET_ACCESS_KEY=...
```

Для первого теста можно добавить `DRY_RUN=true` (тогда загрузки на YouTube не будет).

### 4) Создайте Timer trigger (раз в день)

- Тип: Timer
- Цель: ваш Serverless Container (HTTP-вызов)
- Расписание: ежедневно (пример cron в UI Yandex: `0 9 * * ? *` — 09:00 UTC; проверьте формат в консоли)

### 5) Проверка

- Вызовите контейнер вручную (`/`), проверьте логи.
- Убедитесь, что в bucket появился/обновился `state.json`.
- Проверьте ролики в YouTube Studio.

## Ограничения

- **Только музыка / только при претензии** полностью автоматически не делается: уведомления Content ID надёжно видны в YouTube Studio, а точечное удаление музыки с сохранением речи требует отдельного audio-separation пайплайна.
- Автоматическая публикация не гарантирует отсутствие претензий по авторским правам.
- YouTube/FFmpeg/yt-dlp могут менять поведение/API — проект может потребовать обновления.

## Telegram уведомления

1. Создайте бота в @BotFather и получите токен.
2. Добавьте бота в канал/чат (для канала — администратором с правом постинга).
3. Узнайте \chat_id\ (для приватного канала обычно \-100...\).
4. Добавьте в env/Secrets:
   - \TELEGRAM_BOT_TOKEN\`n   - \TELEGRAM_CHAT_ID\`n
После каждой успешной загрузки контейнер отправит сообщение со ссылкой на YouTube-ролик. Если переменные не заданы, уведомления отключены.

## Encrypted runtime config: готовый алгоритм

Не нужно ничего понимать и вручную собирать формат. Есть три команды.

### 1) Создать ключ шифрования

```powershell
npm run gen:config-key
```

Команда сама запишет `CONFIG_ENCRYPTION_KEY` в локальный `.env` и **не выведет其值 в консоль**. Затем скопируй это же значение из `.env` в переменную окружения `CONFIG_ENCRYPTION_KEY` контейнера в Yandex Cloud (в чат не присылай).

### 2) Обновить токен YouTube

```powershell
npm run auth:youtube
```

Войди под `@zavoztw1`, при предупреждении «Google hasn't verified this app» → **Advanced → Go to ... (unsafe)**. Выданный `YOUTUBE_REFRESH_TOKEN` вставь в локальный `.env` вместо старого.

### 3) Зашифровать и получить готовый объект

```powershell
npm run encrypt:config
```

На выходе будет готовый JSON:

```json
{
  "v": 1,
  "alg": "aes-256-gcm",
  "salt": "...",
  "iv": "...",
  "tag": "...",
  "data": "...",
  "updatedAt": "..."
}
```

Скопируй этот JSON целиком в объект `twitch-justchatting-ru/config.enc.json` в Object Storage (или в локальный `data/config.enc.json`). Редеплой образа не нужен.

Можно сразу записать в локальный файл:

```powershell
npm run encrypt:config -- --out=./data/config.enc.json
```

### Ротация токена одной командой

Когда refresh token протух:

```powershell
npm run rotate:token
```

Команда сама:
1. откроет OAuth-страницу и дождётся подтверждения;
2. запишет новый `YOUTUBE_REFRESH_TOKEN` в локальный `.env`;
3. зашифрует конфиг текущим `CONFIG_ENCRYPTION_KEY`;
4. загрузит его в S3 (`YCF_CONFIG_KEY`) либо запишет в `CONFIG_FILE`, если S3 не настроен.

После этого можно сразу перезапускать workflow — редеплой не нужен.

### Проверка

```powershell
npm run check:config
```

Покажет только флаги (`hasRefreshToken: true` и т.д.), сами токены не выводит.

### Переменные контейнера

- `CONFIG_ENCRYPTION_KEY` — тот же пароль, что в локальном `.env`.
- `YCF_CONFIG_KEY` — ключ объекта в S3 (по умолчанию `twitch-justchatting-ru/config.enc.json`).
- `CONFIG_FILE` — локальный путь (по умолчанию `./data/config.enc.json`).

### Приоритет токена при запуске

1. env `YOUTUBE_ACCESS_TOKEN`
2. зашифрованный конфиг (`youtubeAccessToken`)
3. env `YOUTUBE_REFRESH_TOKEN` или зашифрованный конфиг + client id/secret
4. OAuth-перевыпуск access token

Если конфиг-объект отсутствует или `CONFIG_ENCRYPTION_KEY` не задан — сервис работает по старой схеме, только через env YouTube-переменные.

