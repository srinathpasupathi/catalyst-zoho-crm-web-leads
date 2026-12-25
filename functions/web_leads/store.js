'use strict';
// The only file of this function that talks to Catalyst.
const { zcAuth } = require('@zcatalyst/auth');
const { Datastore } = require('@zcatalyst/datastore');

const TABLE = 'WebLeads';

// ZCQL has no bound parameters. Only hashes and numbers go into a query, and each one is checked here.
const checked = (pattern) => (value) => {
  if (!pattern.test(String(value))) throw new Error('Refused to put this value in a query');
  return String(value);
};
const hex = checked(/^[0-9a-f]{64}$/);
const int = checked(/^\d{1,19}$/);

module.exports = async function open(req) {
  // Admin scope: visitors have no Catalyst account. The checks in index.js run first.
  const app = await zcAuth.init(req, { scope: 'admin' });
  // Always pass the app to the service class, so calls run with the scope you chose.
  const datastore = new Datastore(app);
  const table = datastore.table(TABLE);
  const query = async (zcql) => (await datastore.executeZCQLQuery(zcql)).map((row) => row[TABLE]);

  const list = async (status) => {
    const rows = await query('SELECT ROWID, payload, received_at, attempts, next_attempt_at, note, crm_module, crm_id '
      + `FROM ${TABLE} WHERE status = '${status}' ORDER BY received_at DESC LIMIT 1,101`);
    return {
      more: rows.length > 100,
      leads: rows.slice(0, 100).map((row) => {
        const { first_name = '', last_name = '', email = '', phone = '' } = JSON.parse(row.payload);
        return {
          id: String(row.ROWID),
          name: `${first_name} ${last_name}`.trim(),
          email,
          phone,
          received_at: Number(row.received_at),
          attempts: Number(row.attempts),
          next_attempt_at: Number(row.next_attempt_at),
          reason: row.note,
          crm_record: row.crm_id === '0' ? null : `${row.crm_module} ${row.crm_id}`,
        };
      }),
    };
  };

  return {
    // The unique column decides, also between two requests that arrive together. Do not look first with a SELECT.
    // It does not matter whose row a duplicate is: the form is stored once, and that is what the visitor needs to know.
    save: (row) => table.insertRow(row).catch((err) => { if (err?.code !== 'DUPLICATE_VALUE') throw err; }),

    // Overlapping requests can slip past this count. It slows a bot down, it is not an exact limit.
    countRecent: async (visitor, since, max) => (await query(
      `SELECT ROWID FROM ${TABLE} WHERE visitor_key = '${hex(visitor)}' AND received_at >= ${int(since)} LIMIT 1,${int(max)}`)).length,

    overview: async () => ({ waiting: await list('waiting'), failed: await list('failed') }),

    // Puts an entry into the next run of the worker. False if there is nothing to retry.
    async retry(id, now) {
      const [row] = await query(`SELECT ROWID, status, note FROM ${TABLE} WHERE ROWID = ${int(id)}`);
      if (!row || !['waiting', 'failed'].includes(row.status)) return false;
      const changes = { ROWID: id, next_attempt_at: now };
      if (row.status === 'failed') {
        Object.assign(changes, { status: 'waiting' });
        // A person has looked in CRM and says: the lead is not there, create it.
        if (row.note === 'create_outcome_unknown') changes.create_started = 0;
      }
      await table.updateRow(changes);
      return true;
    },
  };
};
