'use strict';
// The rules: whose lead is it, does CRM know the person, who gets it.
const { randomUUID } = require('node:crypto');
const { CrmError } = require('./crm');
const { toCrm, toNote } = require('./mapping');

const MINUTE = 60 * 1000;
const BATCH = 50;
// A run stops itself after this time. The lease is much longer, so a second run never starts beside a live one.
const MAX_RUN_MS = 8 * MINUTE;
const LEASE_MS = 20 * MINUTE;
// The search of CRM can miss a record that is a few seconds old, so remember for a day which leads this worker created.
const REMEMBER_MS = 24 * 60 * MINUTE;

// 5, 10, 20... minutes, up to 6 hours.
const backoff = (attempts) => Math.min(5 * MINUTE * 2 ** Math.min(attempts - 1, 10), 6 * 60 * MINUTE);

async function chooseOwner(lead, { store, owners }) {
  const { country } = lead.form;
  const group = country && owners.byCountry[country] ? country : 'all';
  const list = group === 'all' ? owners.inTurn : owners.byCountry[group];
  if (!list.length) return; // CRM then uses the user of the connection
  // Only one run works at a time, so the next number cannot be taken twice.
  const turn = await store.lastTurn(group) + 1;
  Object.assign(lead, { owner_group: group, owner_id: list[(turn - 1) % list.length], turn_no: turn });
  // Written down before the lead goes to CRM: a retry keeps this owner.
  await store.update(lead.id, { owner_group: group, owner_id: lead.owner_id, turn_no: turn });
}

async function findRecord(lead, { store, crm, now }) {
  const saved = await store.recentRecord(lead, now() - REMEMBER_MS);
  if (saved && await crm.exists(saved)) return saved;
  return crm.findPerson(lead.form);
}

async function toCrmRecord(lead, deps) {
  const { store, crm, now } = deps;
  if (lead.crm_id !== '0') return { module: lead.crm_module, id: lead.crm_id };

  let record = await findRecord(lead, deps);
  if (!record) {
    // Without an email address CRM cannot tell that a repeated insert is the same lead. So if an earlier answer got lost
    // and the lead is not to be found, a person has to look. Do not insert again.
    if (lead.create_started && !lead.form.email) throw new CrmError('refused', 'create_outcome_unknown');
    if (lead.owner_id === '0') await chooseOwner(lead, deps);
    await store.update(lead.id, { create_started: now() });
    const fields = toCrm(lead.form);
    if (lead.owner_id !== '0') fields.Owner = { id: lead.owner_id };
    try {
      record = { module: 'Leads', id: await crm.createLead(fields) };
    } catch (err) {
      // CRM said no, so nothing was created.
      if (err instanceof CrmError && err.kind !== 'retry') await store.update(lead.id, { create_started: 0 });
      throw err;
    }
  }
  await store.update(lead.id, { crm_module: record.module, crm_id: record.id });
  return record;
}

async function deliver(lead, deps) {
  const { store, crm, now } = deps;
  const record = await toCrmRecord(lead, deps);
  const title = `Web form ${lead.id}`;
  // An earlier attempt may have added the note and lost the answer.
  if (!(lead.note_started && await crm.hasNote(record, title))) {
    await store.update(lead.id, { note_started: now() });
    await crm.addNote(record, title, toNote(lead.form));
  }
  // It is in CRM now. Do not keep a second copy of the personal data.
  await store.update(lead.id, { status: 'done', note: 'none', payload: '{}' });
}

async function run(deps) {
  const { store, now, log } = deps;
  const counts = { done: 0, waiting: 0, failed: 0, errors: 0, stopped: false, busy: false };
  const started = now();
  if (!(await store.dueIds(started, 1)).length) return counts;

  // One run at a time. The run number is unique, so of two runs that start together only one gets it.
  const lock = await store.lockRun({ runId: randomUUID(), now: started, leaseMs: LEASE_MS });
  if (!lock) return { ...counts, busy: true };
  try {
    // The oldest first, so the first form of a person makes the lead and the next ones become notes.
    for (const id of await store.dueIds(now(), BATCH)) {
      if (now() - started > MAX_RUN_MS) break;
      let lead;
      try {
        lead = await store.get(id);
        if (!lead) continue;
        lead.attempts += 1;
        await store.update(id, { attempts: lead.attempts, next_attempt_at: now() + backoff(lead.attempts) });
        await deliver(lead, deps);
        counts.done++;
      } catch (err) {
        if (!(err instanceof CrmError)) {
          // One bad row must not stop the rest. It stays waiting, and a later run tries again.
          counts.errors++;
          log('Could not process entry', id, `code=${err?.code || err?.name} status=${err?.statusCode || 'none'}`);
          continue;
        }
        const status = err.kind === 'refused' ? 'failed' : 'waiting';
        counts[status]++;
        await store.update(id, { status, note: err.reason });
        log(status === 'failed' ? 'Needs a person' : 'Will try again', id, err.reason);
        if (err.kind === 'stop') { counts.stopped = true; break; }
      }
    }
  } finally {
    await store.unlockRun(lock, now());
  }
  return counts;
}

module.exports = { run, backoff, LEASE_MS };
