/**
 * Business logic — same rules as the old Code.gs (Apps Script) version:
 *  - "Leads" tab in the main spreadsheet is the shared incoming queue.
 *  - "Callers" tab is the registry (ChatID / Name / Active / SheetURL).
 *  - Each caller's assigned leads go either into an auto-created tab
 *    inside the MAIN spreadsheet (SheetURL blank), or into the FIRST
 *    tab of their own external, already-existing Google Sheet
 *    (SheetURL filled in).
 */
const sheetsApi = require('./sheetsApi');

const LEADS_SHEET = 'Leads';
const CALLERS_SHEET = 'Callers';

// Column indexes (1-based) for the shared Leads queue AND any
// auto-created internal caller tab. "Region" is appended at the end
// so it doesn't renumber/break any of the original columns.
const COL = {
  ID: 1, NAME: 2, PHONE: 3, EMAIL: 4, STATUS: 5, REMARK: 6,
  ASSIGNED_CHATID: 7, ASSIGNED_NAME: 8, ASSIGNED_AT: 9, LAST_UPDATED: 10, CREATED_AT: 11,
  REGION: 12
};
const LEAD_HEADERS = ['ID', 'Name', 'Phone', 'Email', 'Status', 'Remark',
  'AssignedToChatId', 'AssignedToName', 'AssignedAt', 'LastUpdated', 'CreatedAt', 'Region'];

// Column layout for an EXTERNAL, already-existing caller Sheet.
// "Region" appended at the end for the same reason.
const EXT_COL = { NAME: 1, PHONE: 2, STATUS: 3, REMARK: 4, ASSIGNED_AT: 5, REGION: 6 };
const EXT_HEADERS = ['Name', 'Phone', 'Status', 'Remark', 'AssignedAt', 'Region'];

const STATUS_OPTIONS = ['New Leads', 'Contacted', 'Follow up', 'Not Interested', 'Made appointment', 'Closed', 'Throw'];
const STATUS_NEW = 'New Leads';

function config() {
  return {
    SPREADSHEET_ID: process.env.SPREADSHEET_ID,
    LEADS_SHEET,
    CALLERS_SHEET
  };
}

/** Finds a caller's registry row by chatId. Returns null if not found. */
async function findCaller(chatId) {
  const cfg = config();
  const rows = await sheetsApi.getValues(cfg.SPREADSHEET_ID, cfg.CALLERS_SHEET);
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    if (String(row[0]) === String(chatId)) {
      return {
        chatId: row[0],
        name: row[1],
        active: row[2] === true || String(row[2]).toUpperCase() === 'TRUE',
        sheetUrl: row[3] ? String(row[3]).trim() : ''
      };
    }
  }
  return null;
}

function extractSpreadsheetId(urlOrId) {
  const match = String(urlOrId).match(/\/d\/([a-zA-Z0-9-_]+)/);
  return match ? match[1] : String(urlOrId).trim();
}

function callerTabName(caller) {
  const safeName = String(caller.name).replace(/[\\\/\?\*\[\]:]/g, '').substring(0, 60);
  return (safeName || 'Caller') + '_' + caller.chatId;
}

/**
 * Ensures the caller's auto-created internal tab exists (inside the
 * MAIN spreadsheet). Creates it with headers if missing. Returns
 * { spreadsheetId, tabName, sheetId }.
 */
async function getOrCreateInternalTab(caller) {
  const cfg = config();
  const tabName = callerTabName(caller);
  let meta = await sheetsApi.getSheetMeta(cfg.SPREADSHEET_ID, tabName);
  if (!meta) {
    const sheetId = await sheetsApi.createSheetTab(cfg.SPREADSHEET_ID, tabName, LEAD_HEADERS);
    meta = { sheetId, title: tabName };
  } else {
    await ensureInternalHeaders(cfg.SPREADSHEET_ID, tabName);
  }
  return { spreadsheetId: cfg.SPREADSHEET_ID, tabName, sheetId: meta.sheetId };
}

/** Makes sure a pre-existing internal tab has the "Region" column (added later). */
async function ensureInternalHeaders(spreadsheetId, tabName) {
  const rows = await sheetsApi.getValues(spreadsheetId, tabName);
  if (rows.length === 0) return;
  const header = rows[0][COL.REGION - 1];
  if (!header) {
    await sheetsApi.setCell(spreadsheetId, tabName, 1, COL.REGION, 'Region');
  }
}

/** Makes sure an external caller Sheet has the "AssignedAt"/"Region" columns. */
async function ensureExternalHeaders(spreadsheetId, tabName) {
  const rows = await sheetsApi.getValues(spreadsheetId, tabName);
  if (rows.length === 0) {
    for (let c = 0; c < EXT_HEADERS.length; c++) {
      await sheetsApi.setCell(spreadsheetId, tabName, 1, c + 1, EXT_HEADERS[c]);
    }
    return;
  }
  if (!rows[0][EXT_COL.ASSIGNED_AT - 1]) {
    await sheetsApi.setCell(spreadsheetId, tabName, 1, EXT_COL.ASSIGNED_AT, 'AssignedAt');
  }
  if (!rows[0][EXT_COL.REGION - 1]) {
    await sheetsApi.setCell(spreadsheetId, tabName, 1, EXT_COL.REGION, 'Region');
  }
}

/**
 * Decides WHERE this caller's assigned leads should go.
 * Returns { spreadsheetId, tabName, sheetId, external }.
 * Falls back to the internal tab if the external Sheet can't be
 * opened (bad link, or the service account lacks access to it).
 */
async function getCallerDestination(caller) {
  if (caller.sheetUrl) {
    try {
      const ssId = extractSpreadsheetId(caller.sheetUrl);
      const meta = await sheetsApi.getFirstSheetMeta(ssId);
      await ensureExternalHeaders(ssId, meta.title);
      return { spreadsheetId: ssId, tabName: meta.title, sheetId: meta.sheetId, external: true };
    } catch (err) {
      console.error(`getCallerDestination: failed to open external sheet for ${caller.name}:`, err.message);
      // fall through to the internal tab
    }
  }
  const internal = await getOrCreateInternalTab(caller);
  return { ...internal, external: false };
}

/** Direct link to a specific tab/spreadsheet. */
function getSheetLink(spreadsheetId, sheetId) {
  return `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit#gid=${sheetId}`;
}

module.exports = {
  COL, EXT_COL, LEAD_HEADERS, EXT_HEADERS, STATUS_OPTIONS, STATUS_NEW,
  config, findCaller, getCallerDestination, getSheetLink, callerTabName
};
