'use strict';
// A job function. A cron starts it every few minutes.
const { makeCrm } = require('./crm');
const { readSettings, SettingsError } = require('./settings');
const open = require('./store');
const { run } = require('./worker');

module.exports = async (jobRequest, context) => {
  try {
    const settings = readSettings(process.env);
    const { store, crmHeaders } = await open(context);
    // If the token cannot be had, the job fails here. The entries stay as they are, and the next run tries again.
    const authHeaders = settings.standIn ? {} : await crmHeaders(settings.connection);
    const crm = makeCrm({ apiUrl: settings.apiUrl, authHeaders });
    const counts = await run({ store, crm, owners: settings.owners, now: Date.now, log: console.error });
    console.log('Run finished', JSON.stringify(counts));
    // A failed job is easy to spot in the console.
    if (counts.failed || counts.errors || counts.stopped) context.closeWithFailure(); else context.closeWithSuccess();
  } catch (err) {
    // The message of an SDK error can hold a raw reply, and with it a token. Log only code and status.
    console.error('Job failed', err instanceof SettingsError ? err.message : `code=${err?.code || err?.name} status=${err?.statusCode || 'none'}`);
    context.closeWithFailure();
  }
};
