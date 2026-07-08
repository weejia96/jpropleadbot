/**
 * Pulls new leads from each region's existing Google Sheet into the
 * central "Leads" queue, tagged with that region.
 *
 * Only 5 fields ever matter to callers: Region / Name / Phone /
 * Status / Remark. Campaign / Adset Name / Ad Name / etc in the
 * source sheets are ignored entirely - not copied anywhere.
 *
 * Config lives in a "RegionSources" tab in the MAIN spreadsheet:
 *   Region | SourceSheetURL | SourceTab | NameHeader | PhoneHeader | EmailHeader | LastSyncedRow
 *
 * Matching is done by HEADER NAME (not fixed column letters), so
 * each region's sheet can have totally different column layouts -
 * you just tell it which header text means "Name" and which means
 * "Phone" for that particular sheet.
 */
const sheetsApi = require('./sheetsApi');
const cs = require('./callerService');

const REGIONS_SHEET = 'RegionSources';

function extractId(urlOrId) {
  const match = String(urlOrId).match(/\/d\/([a-zA-Z0-9-_]+)/);
  return match ? match[1] : String(urlOrId).trim();
}

function findHeaderIndex(headerRow, headerName) {
  if (!headerName) return -1;
  const target = String(headerName).trim().toLowerCase();
  for (let i = 0; i < headerRow.length; i++) {
    if (String(headerRow[i]).trim().toLowerCase() === target) return i;
  }
  return -1;
}

/** Reads the RegionSources config tab. */
async function getRegionSources() {
  const cfg = cs.config();
  const rows = await sheetsApi.getValues(cfg.SPREADSHEET_ID, REGIONS_SHEET);
  const sources = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    if (!r[0]) continue; // blank Region = skip this row
    sources.push({
      rowIndex1Based: i + 1,
      region: String(r[0]).trim(),
      sourceSpreadsheetId: extractId(r[1]),
      sourceTab: r[2],
      nameHeader: r[3],
      phoneHeader: r[4],
      emailHeader: r[5] || '',
      lastSyncedRow: parseInt(r[6], 10) || 0
    });
  }
  return sources;
}

/** Pulls any rows added since the last sync for ONE region source. */
async function syncRegion(source) {
  const rows = await sheetsApi.getValues(source.sourceSpreadsheetId, source.sourceTab);
  if (rows.length === 0) return 0;

  const header = rows[0];
  const dataRows = rows.slice(1);

  const nameIdx = findHeaderIndex(header, source.nameHeader);
  const phoneIdx = findHeaderIndex(header, source.phoneHeader);
  const emailIdx = source.emailHeader ? findHeaderIndex(header, source.emailHeader) : -1;

  if (nameIdx === -1 || phoneIdx === -1) {
    console.error(`syncRegion: can't find "${source.nameHeader}"/"${source.phoneHeader}" headers for region ${source.region}`);
    return 0;
  }

  const newRows = dataRows.slice(source.lastSyncedRow);
  if (newRows.length === 0) return 0;

  const cfg = cs.config();
  let imported = 0;

  for (const row of newRows) {
    const name = row[nameIdx];
    const phone = row[phoneIdx];
    if (!name && !phone) continue; // skip blank rows

    const leadRow = [];
    leadRow[cs.COL.ID - 1] = 'R' + Date.now() + Math.floor(Math.random() * 1000);
    leadRow[cs.COL.NAME - 1] = name || '';
    leadRow[cs.COL.PHONE - 1] = phone || '';
    leadRow[cs.COL.EMAIL - 1] = emailIdx !== -1 ? (row[emailIdx] || '') : '';
    leadRow[cs.COL.STATUS - 1] = cs.STATUS_NEW;   // always starts fresh in OUR pipeline
    leadRow[cs.COL.REMARK - 1] = '';              // always starts blank in OUR pipeline
    leadRow[cs.COL.CREATED_AT - 1] = new Date().toISOString();
    leadRow[cs.COL.REGION - 1] = source.region;

    await sheetsApi.appendRow(cfg.SPREADSHEET_ID, cfg.LEADS_SHEET, leadRow);
    imported++;
  }

  const newLastSyncedRow = dataRows.length;
  await sheetsApi.setCell(cfg.SPREADSHEET_ID, REGIONS_SHEET, source.rowIndex1Based, 7, newLastSyncedRow);

  return imported;
}

/** Syncs every configured region source. Returns total leads imported. */
async function syncAllRegions() {
  const sources = await getRegionSources();
  let total = 0;
  for (const source of sources) {
    try {
      total += await syncRegion(source);
    } catch (err) {
      console.error(`syncAllRegions: failed for region ${source.region}:`, err.message);
    }
  }
  return total;
}

/** Distinct regions currently available in the unassigned queue, with counts. */
async function getAvailableRegions() {
  const cfg = cs.config();
  const rows = await sheetsApi.getValues(cfg.SPREADSHEET_ID, cfg.LEADS_SHEET);
  const counts = {};
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    if (row[cs.COL.STATUS - 1] === cs.STATUS_NEW && !row[cs.COL.ASSIGNED_CHATID - 1]) {
      const region = row[cs.COL.REGION - 1] || '未分类';
      counts[region] = (counts[region] || 0) + 1;
    }
  }
  return counts;
}

module.exports = { getRegionSources, syncRegion, syncAllRegions, getAvailableRegions, REGIONS_SHEET };
