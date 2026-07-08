require('dotenv').config();
const express = require('express');
const { handleTelegramUpdate } = require('./bot');
const { answerCallbackQuery } = require('./lib/telegram');
const regionSync = require('./lib/regionSync');

const app = express();
app.use(express.json());

// ---- de-dup Telegram updates (protects against webhook retries) ----
const recentUpdateIds = [];
const MAX_TRACKED = 50;
function isDuplicateUpdate(updateId) {
  if (!updateId) return false;
  if (recentUpdateIds.includes(updateId)) return true;
  recentUpdateIds.push(updateId);
  if (recentUpdateIds.length > MAX_TRACKED) recentUpdateIds.shift();
  return false;
}

// ---- simple async lock so two callers can't grab the same lead ----
// (equivalent to Apps Script's LockService.getScriptLock())
let lockChain = Promise.resolve();
function withLock(fn) {
  const run = lockChain.then(fn, fn);
  lockChain = run.then(() => {}, () => {});
  return run;
}

app.get('/', (req, res) => {
  res.send('OK - Lead Assignment Bot is running.');
});

app.post('/telegram-webhook', (req, res) => {
  // Respond immediately - Telegram retries (and duplicate sends) happen
  // when it doesn't get a fast ack, so don't make it wait on Sheets API calls.
  res.send('OK');

  const update = req.body;
  if (isDuplicateUpdate(update.update_id)) return;

  withLock(() => handleTelegramUpdate(update, answerCallbackQuery))
    .catch(err => console.error('handleTelegramUpdate error:', err));
});

// ---- pull new leads from each region's own Sheet into the main queue ----
// Trigger this either by an external cron (e.g. cron-job.org hitting this
// URL every few minutes - works even on Render's free tier, since an
// incoming request wakes the service up) or by the in-process timer below.
app.get('/sync', async (req, res) => {
  if (process.env.SYNC_SECRET && req.query.secret !== process.env.SYNC_SECRET) {
    return res.status(401).send('Unauthorized');
  }
  try {
    const imported = await regionSync.syncAllRegions();
    res.send(`OK - imported ${imported} new lead(s).`);
  } catch (err) {
    console.error('/sync error:', err);
    res.status(500).send('Sync failed: ' + err.message);
  }
});

const port = process.env.PORT || 3000;
app.listen(port, () => console.log(`Lead bot listening on port ${port}`));

// Optional in-process auto-sync (only fires while the service is awake -
// on a paid/always-on plan this alone is enough; on the free tier, pair
// it with an external cron hitting /sync so it also runs while asleep).
const syncMinutes = parseInt(process.env.SYNC_INTERVAL_MINUTES, 10);
if (syncMinutes > 0) {
  setInterval(() => {
    regionSync.syncAllRegions()
      .then(n => { if (n > 0) console.log(`auto-sync: imported ${n} new lead(s)`); })
      .catch(err => console.error('auto-sync error:', err));
  }, syncMinutes * 60 * 1000);
}
