/**
 * Same behavior as the old Code.gs: caller messages the bot, it
 * checks/assigns leads in Google Sheets. This file has no Telegram-
 * or Sheets-API-specific plumbing — that lives in lib/.
 *
 * NEW: leads are tagged by Region (synced in from each region's own
 * source sheet via lib/regionSync.js). When a caller asks for a new
 * lead, they now pick WHICH region they want from a button menu,
 * instead of just getting whatever's oldest.
 */
const sheetsApi = require('./lib/sheetsApi');
const cs = require('./lib/callerService');
const regionSync = require('./lib/regionSync');
const { sendTelegramMessage, mainKeyboard } = require('./lib/telegram');

async function handleTelegramUpdate(update, answerCallbackQuery) {
  let chatId, text;

  if (update.message) {
    chatId = update.message.chat.id;
    text = (update.message.text || '').trim();
  } else if (update.callback_query) {
    chatId = update.callback_query.message.chat.id;
    text = update.callback_query.data;
    await answerCallbackQuery(update.callback_query.id);
  } else {
    return;
  }

  if (text.startsWith('REGION:')) {
    await assignFromRegion(chatId, text.slice('REGION:'.length));
    return;
  }

  const lower = text.toLowerCase();

  // NOTE: reply-keyboard buttons send their label as plain text, so we
  // match on the actual emoji labels here (a previous version only
  // checked for '/lead' and 'GET_LEAD', which the buttons never sent).
  if (lower === '/start') {
    await sendWelcome(chatId);
  } else if (lower === '/lead' || text === '🆕 Get New Lead') {
    await handleGetLeadRequest(chatId);
  } else if (lower === '/mycalls' || text === "📊 Today's Calls") {
    await handleTodayCount(chatId);
  } else {
    await sendTelegramMessage(chatId, '不认得这个指令,用下面的按钮,或输入 /lead 或 /mycalls。', mainKeyboard());
  }
}

async function sendWelcome(chatId) {
  const caller = await cs.findCaller(chatId);
  if (!caller) {
    await sendTelegramMessage(chatId,
      `你好!你的 Telegram Chat ID 是 ${chatId}\n\n` +
      '这个还没被登记为合法的 caller,请把这个 ID 给管理员,加进 Callers 分页才能开始用。');
    return;
  }
  const dest = await cs.getCallerDestination(caller);
  await sendTelegramMessage(chatId,
    `你好 ${caller.name}!准备好了,点下面按钮开始。\n\n` +
    `📄 你的名单表格: ${cs.getSheetLink(dest.spreadsheetId, dest.sheetId)}`,
    mainKeyboard());
}

/** Step 1 of getting a lead: check cap, then show a region menu to pick from. */
async function handleGetLeadRequest(chatId) {
  const caller = await cs.findCaller(chatId);
  if (!caller || !caller.active) {
    await sendTelegramMessage(chatId, `你还没被登记为合法的 caller(或已被停用)。把你的 Chat ID 给管理员:${chatId}`);
    return;
  }

  const dest = await cs.getCallerDestination(caller);
  const unfinished = await findUnfinishedLead(dest);
  if (unfinished) {
    await sendTelegramMessage(chatId,
      '⛔ 你手上还有一条还没处理的名单,先更新它的 Status / Remark,再来要新的:\n\n' +
      `姓名: ${unfinished.name}\n电话: ${unfinished.phone}\n\n` +
      `📄 去这里更新: ${cs.getSheetLink(dest.spreadsheetId, dest.sheetId)}`);
    return;
  }

  const counts = await regionSync.getAvailableRegions();
  const regions = Object.keys(counts);
  if (regions.length === 0) {
    await sendTelegramMessage(chatId, '目前没有新名单可以分配,晚点再试。');
    return;
  }

  const buttons = regions.map(r => ([{ text: `${r} (${counts[r]})`, callback_data: `REGION:${r}` }]));
  await sendTelegramMessage(chatId, '请选择你要的地区:', { inline_keyboard: buttons });
}

/** Step 2: caller picked a region button, actually assign from that region. */
async function assignFromRegion(chatId, region) {
  const caller = await cs.findCaller(chatId);
  if (!caller || !caller.active) {
    await sendTelegramMessage(chatId, `你还没被登记为合法的 caller(或已被停用)。把你的 Chat ID 给管理员:${chatId}`);
    return;
  }

  const dest = await cs.getCallerDestination(caller);

  // re-check cap in case of a race (e.g. they tapped an old menu twice)
  const unfinished = await findUnfinishedLead(dest);
  if (unfinished) {
    await sendTelegramMessage(chatId,
      '⛔ 你手上还有一条还没处理的名单,先更新它的 Status / Remark,再来要新的:\n\n' +
      `姓名: ${unfinished.name}\n电话: ${unfinished.phone}`);
    return;
  }

  const cfg = cs.config();
  const queueRows = await sheetsApi.getValues(cfg.SPREADSHEET_ID, cfg.LEADS_SHEET);

  for (let i = 1; i < queueRows.length; i++) {
    const row = queueRows[i];
    const rowRegion = row[cs.COL.REGION - 1] || '未分类';
    if (row[cs.COL.STATUS - 1] === cs.STATUS_NEW && !row[cs.COL.ASSIGNED_CHATID - 1] && rowRegion === region) {
      const rowIndex1Based = i + 1;

      const name = row[cs.COL.NAME - 1];
      const phone = row[cs.COL.PHONE - 1];
      const email = row[cs.COL.EMAIL - 1];
      const status = row[cs.COL.STATUS - 1];

      if (dest.external) {
        const newRow = [];
        newRow[cs.EXT_COL.NAME - 1] = name;
        newRow[cs.EXT_COL.PHONE - 1] = phone;
        newRow[cs.EXT_COL.STATUS - 1] = status;
        newRow[cs.EXT_COL.REMARK - 1] = '';
        newRow[cs.EXT_COL.ASSIGNED_AT - 1] = new Date().toISOString();
        newRow[cs.EXT_COL.REGION - 1] = rowRegion;
        await sheetsApi.appendRow(dest.spreadsheetId, dest.tabName, newRow);
      } else {
        row[cs.COL.ASSIGNED_CHATID - 1] = chatId;
        row[cs.COL.ASSIGNED_NAME - 1] = caller.name;
        row[cs.COL.ASSIGNED_AT - 1] = new Date().toISOString();
        await sheetsApi.appendRow(dest.spreadsheetId, dest.tabName, row);
      }

      const leadsMeta = await sheetsApi.getSheetMeta(cfg.SPREADSHEET_ID, cfg.LEADS_SHEET);
      await sheetsApi.deleteRow(cfg.SPREADSHEET_ID, leadsMeta.sheetId, rowIndex1Based);

      await sendTelegramMessage(chatId,
        `✅ 分配给你一条新名单(${rowRegion}):\n\n` +
        `姓名: ${name}\n电话: ${phone}\n` +
        (email ? `邮箱: ${email}\n` : '') +
        '\n处理完记得更新 Status 跟 Remark。\n\n' +
        `📄 你的名单表格: ${cs.getSheetLink(dest.spreadsheetId, dest.sheetId)}`);
      return;
    }
  }

  await sendTelegramMessage(chatId, `${region} 刚好被别人拿走了,重新发一次 /lead 再选一次。`);
}

/** Returns the first unfinished (Status still New Leads) row in a destination, or null. */
async function findUnfinishedLead(dest) {
  const nameCol = dest.external ? cs.EXT_COL.NAME : cs.COL.NAME;
  const phoneCol = dest.external ? cs.EXT_COL.PHONE : cs.COL.PHONE;
  const statusCol = dest.external ? cs.EXT_COL.STATUS : cs.COL.STATUS;

  const rows = await sheetsApi.getValues(dest.spreadsheetId, dest.tabName);
  for (let i = 1; i < rows.length; i++) {
    if (rows[i][statusCol - 1] === cs.STATUS_NEW) {
      return { name: rows[i][nameCol - 1], phone: rows[i][phoneCol - 1] };
    }
  }
  return null;
}

async function handleTodayCount(chatId) {
  const caller = await cs.findCaller(chatId);
  if (!caller) {
    await sendTelegramMessage(chatId, '你还没被登记为合法的 caller。');
    return;
  }

  const dest = await cs.getCallerDestination(caller);
  const assignedAtCol = dest.external ? cs.EXT_COL.ASSIGNED_AT : cs.COL.ASSIGNED_AT;
  const rows = await sheetsApi.getValues(dest.spreadsheetId, dest.tabName);
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  let count = 0;
  for (let i = 1; i < rows.length; i++) {
    const raw = rows[i][assignedAtCol - 1];
    if (!raw) continue;
    const d = new Date(raw);
    if (!isNaN(d) && d >= today) count++;
  }

  await sendTelegramMessage(chatId,
    `📊 ${caller.name},你今天一共拿了 ${count} 条名单。\n\n` +
    `📄 你的名单表格: ${cs.getSheetLink(dest.spreadsheetId, dest.sheetId)}`);
}

module.exports = { handleTelegramUpdate };
