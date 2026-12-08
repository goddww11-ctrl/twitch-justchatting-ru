FROM node:20-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg ca-certificates curl python3 \
  && rm -rf /var/lib/apt/lists/*

# yt-dlp standalone binary (used for clip discovery + download)
RUN curl -L https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp \
  && chmod a+rx /usr/local/bin/yt-dlp

WORKDIR /app

COPY package.json ./
RUN npm install --omit=dev

COPY . .

ENV NODE_ENV=production \
    PORT=8080 \
    YTDLP_PATH=yt-dlp \
    FFMPEG_PATH=ffmpeg \
    FFPROBE_PATH=ffprobe \
    TMP_DIR=/tmp/twitch-justchatting-ru

EXPOSE 8080

CMD ["node", "server.mjs"]
