/**
 * Low-level Google Sheets API v4 wrappers, authenticated as a Service
 * Account (JWT). This replaces Apps Script's SpreadsheetApp — same
 * underlying spreadsheet(s), different way of talking to them.
 */
const { google } = require('googleapis');

let sheetsClientPromise = null;

function getAuth() {
  const email = process.env.GOOGLE_CLIENT_EMAIL;
  const key = (process.env.GOOGLE_PRIVATE_KEY || '').replace(/\\n/g, '\n');
  if (!email || !key) {
    throw new Error('Missing GOOGLE_CLIENT_EMAIL / GOOGLE_PRIVATE_KEY env vars');
  }
  return new google.auth.JWT(email, null, key, ['https://www.googleapis.com/auth/spreadsheets']);
}

async function getSheetsClient() {
  if (!sheetsClientPromise) {
    sheetsClientPromise = (async () => {
      const auth = getAuth();
      await auth.authorize();
      return google.sheets({ version: 'v4', auth });
    })();
  }
  return sheetsClientPromise;
}

/** Reads ALL values (including header row) from a tab, by name. */
async function getValues(spreadsheetId, tabName) {
  const sheets = await getSheetsClient();
  const res = await sheets.spreadsheets.values.get({
    spreadsheetId,
    range: `'${tabName}'!A:Z`
  });
  return res.data.values || [];
}

/** Appends a single row (array of cell values) to the end of a tab. */
async function appendRow(spreadsheetId, tabName, rowValues) {
  const sheets = await getSheetsClient();
  await sheets.spreadsheets.values.append({
    spreadsheetId,
    range: `'${tabName}'!A:Z`,
    valueInputOption: 'USER_ENTERED',
    requestBody: { values: [rowValues] }
  });
}

/** Overwrites a single cell (1-based row/col). */
async function setCell(spreadsheetId, tabName, row, col, value) {
  const sheets = await getSheetsClient();
  const colLetter = colToLetter(col);
  await sheets.spreadsheets.values.update({
    spreadsheetId,
    range: `'${tabName}'!${colLetter}${row}`,
    valueInputOption: 'USER_ENTERED',
    requestBody: { values: [[value]] }
  });
}

/** Returns the numeric sheetId (gid) for a tab name, or null if missing. */
async function getSheetMeta(spreadsheetId, tabName) {
  const sheets = await getSheetsClient();
  const res = await sheets.spreadsheets.get({ spreadsheetId });
  const sheet = res.data.sheets.find(s => s.properties.title === tabName);
  return sheet ? sheet.properties : null;
}

/** Returns the properties of the FIRST tab in a spreadsheet. */
async function getFirstSheetMeta(spreadsheetId) {
  const sheets = await getSheetsClient();
  const res = await sheets.spreadsheets.get({ spreadsheetId });
  return res.data.sheets[0].properties;
}

/** Deletes a single row (1-based row number) from a tab. */
async function deleteRow(spreadsheetId, sheetId, rowNumber1Based) {
  const sheets = await getSheetsClient();
  await sheets.spreadsheets.batchUpdate({
    spreadsheetId,
    requestBody: {
      requests: [{
        deleteDimension: {
          range: {
            sheetId,
            dimension: 'ROWS',
            startIndex: rowNumber1Based - 1,
            endIndex: rowNumber1Based
          }
        }
      }]
    }
  });
}

/** Creates a new tab with the given header row. Returns its sheetId. */
async function createSheetTab(spreadsheetId, tabName, headers) {
  const sheets = await getSheetsClient();
  const res = await sheets.spreadsheets.batchUpdate({
    spreadsheetId,
    requestBody: { requests: [{ addSheet: { properties: { title: tabName } } }] }
  });
  const newSheetId = res.data.replies[0].addSheet.properties.sheetId;
  await sheets.spreadsheets.values.update({
    spreadsheetId,
    range: `'${tabName}'!A1`,
    valueInputOption: 'USER_ENTERED',
    requestBody: { values: [headers] }
  });
  return newSheetId;
}

function colToLetter(col) {
  let letter = '';
  while (col > 0) {
    const rem = (col - 1) % 26;
    letter = String.fromCharCode(65 + rem) + letter;
    col = Math.floor((col - 1) / 26);
  }
  return letter;
}

module.exports = {
  getSheetsClient,
  getValues,
  appendRow,
  setCell,
  getSheetMeta,
  getFirstSheetMeta,
  deleteRow,
  createSheetTab
};
