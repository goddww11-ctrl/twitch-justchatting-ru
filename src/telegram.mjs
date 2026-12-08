export async function sendTelegramNotification({
  botToken,
  chatId,
  text,
  disableWebPagePreview = false,
}) {
  const token = String(botToken || '').trim();
  const chat = String(chatId || '').trim();
  if (!token || !chat) return { skipped: true, reason: 'TELEGRAM_BOT_TOKEN/TELEGRAM_CHAT_ID not configured' };

  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      chat_id: chat,
      text,
      disable_web_page_preview: disableWebPagePreview,
    }),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.ok) {
    const desc = data?.description || `HTTP ${res.status}`;
    throw new Error(`Telegram sendMessage failed: ${desc}`);
  }
  return { ok: true, messageId: data?.result?.message_id };
}
