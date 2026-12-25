'use strict';
// The only file of the worker that talks to Catalyst.
const { zcAuth } = require('@zcatalyst/auth');
const { Connections } = require('@zcatalyst/connections');
const { Datastore } = require('@zcatalyst/datastore');

const LEADS = 'WebLeads';
const RUNS = 'WebLeadRuns';

// ZCQL has no bound parameters. Everything that goes into a query passes one of these.
const checked = (pattern) => (value) => {
  if (!pattern.test(String(value))) throw new Error('Refused to put this value in a query');
  return String(value);
};
const int = checked(/^\d{1,19}$/);
const key = checked(/^([0-9a-f]{64}|none)$/);
const group = checked(/^([A-Z]{2}|all)$/);

module.exports = async function open(context) {
  // Admin scope, because a job has no signed-in user.
  // Always pass the app to the service class, so calls run with the scope you chose.
  const app = await zcAuth.init(context, { scope: 'admin' });
  const datastore = new Datastore(app);
  const select = async (table, zcql) => (await datastore.executeZCQLQuery(zcql)).map((row) => row[table]);

  const store = {
    dueIds: async (now, limit) => (await select(LEADS, `SELECT ROWID FROM ${LEADS} WHERE status = 'waiting' `
      + `AND next_attempt_at <= ${int(now)} ORDER BY received_at ASC LIMIT 1,${int(limit)}`)).map((row) => String(row.ROWID)),

    async get(id) {
      const [row] = await select(LEADS, 'SELECT payload, status, attempts, received_at, email_key, phone_key, crm_module, crm_id, '
        + `owner_id, create_started, note_started FROM ${LEADS} WHERE ROWID = ${int(id)}`);
      if (!row || row.status !== 'waiting') return null;
      return {
        ...row,
        id,
        form: JSON.parse(row.payload),
        // Numbers come back as text.
        attempts: Number(row.attempts),
        create_started: Number(row.create_started),
        note_started: Number(row.note_started),
      };
    },

    update: (id, columns) => datastore.table(LEADS).updateRow({ ROWID: int(id), ...columns }),

    // The lead that this worker created for the same person a short time ago. This asks for the time of the create,
    // not for the time of the form: forms can wait for days while CRM is down.
    async recentRecord(lead, since) {
      const wanted = [['email_key', lead.email_key]];
      // The same rule as in crm.js: a phone alone only counts if there is no email address.
      if (lead.email_key === 'none') wanted.push(['phone_key', lead.phone_key]);
      for (const [column, value] of wanted) {
        if (value === 'none') continue;
        const [row] = await select(LEADS, `SELECT crm_module, crm_id FROM ${LEADS} WHERE ${column} = '${key(value)}' `
          + `AND crm_id != '0' AND create_started >= ${int(since)} ORDER BY create_started DESC LIMIT 1,1`);
        if (row) return { module: row.crm_module, id: String(row.crm_id) };
      }
      return null;
    },

    async lastTurn(name) {
      const [row] = await select(LEADS, `SELECT turn_no FROM ${LEADS} WHERE owner_group = '${group(name)}' ORDER BY turn_no DESC LIMIT 1,1`);
      return row ? Number(row.turn_no) : 0;
    },

    // A conditional UPDATE is not a lock; use an insert into a unique column. Returns null if another run is at work.
    async lockRun({ runId, now, leaseMs }) {
      const [last] = await select(RUNS, `SELECT run_no, started_at, finished_at FROM ${RUNS} WHERE run_no > 0 ORDER BY run_no DESC LIMIT 1,1`);
      if (last && Number(last.finished_at) === 0 && Number(last.started_at) + leaseMs > now) return null;
      const runNo = (last ? Number(last.run_no) : 0) + 1;
      try {
        const row = await datastore.table(RUNS).insertRow({ run_key: `run-${runNo}`, run_no: runNo, run_id: runId, started_at: now, finished_at: 0 });
        return String(row.ROWID);
      } catch (err) {
        if (err?.code !== 'DUPLICATE_VALUE') throw err;
        // The SDK sends an insert again after a broken connection, so the duplicate can be our own row.
        const [row] = await select(RUNS, `SELECT ROWID, run_id FROM ${RUNS} WHERE run_key = 'run-${int(runNo)}'`);
        return row?.run_id === runId ? String(row.ROWID) : null;
      }
    },
    unlockRun: (id, now) => datastore.table(RUNS).updateRow({ ROWID: int(id), finished_at: now }),
  };

  // The header with the access token. Ask for it in every run, store it nowhere, and never log it.
  async function crmHeaders(name) {
    const { headers } = (await new Connections(app).getConnectionCredentials(name)) || {};
    const value = Object.entries(headers || {}).find(([header]) => header.toLowerCase() === 'authorization')?.[1];
    if (typeof value !== 'string' || !/^[\x21-\x7e]+( [\x21-\x7e]+)?$/.test(value)) throw new Error('The connection gave no usable token');
    return { Authorization: value };
  }

  return { store, crmHeaders };
};
