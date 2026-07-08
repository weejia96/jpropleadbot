/**
 * Telegram Bot API helpers (plain HTTPS calls, no SDK needed).
 */
async function sendTelegramMessage(chatId, text, replyMarkup) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const url = `https://api.telegram.org/bot${token}/sendMessage`;
  const payload = { chat_id: chatId, text };
  if (replyMarkup) payload.reply_markup = replyMarkup;

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  if (!res.ok) {
    console.error('sendTelegramMessage failed', res.status, await res.text());
  }
}

async function answerCallbackQuery(callbackQueryId) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const url = `https://api.telegram.org/bot${token}/answerCallbackQuery`;
  await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ callback_query_id: callbackQueryId })
  });
}

function mainKeyboard() {
  return {
    keyboard: [
      [{ text: '🆕 Get New Lead' }],
      [{ text: "📊 Today's Calls" }]
    ],
    resize_keyboard: true
  };
}

module.exports = { sendTelegramMessage, answerCallbackQuery, mainKeyboard };
