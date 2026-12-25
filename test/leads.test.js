'use strict';
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { startCatalyst } = require('./fake-catalyst');
const { startCrm } = require('./fake-crm');

const KEY = 'made-up-admin-key-for-the-tests-0123456789';
const SITE = 'https://www.example.com';
const MINUTE = 60 * 1000;
const realNow = Date.now;
let catalyst;
let crm;
let server;
let url;
let web;
let worker;
let logs;
let clock = 0;

before(async () => {
  catalyst = await startCatalyst();
  crm = await startCrm();
  web = require('../functions/web_leads');
  worker = require('../functions/crm_worker');
  server = http.createServer((req, res) => { Object.assign(req.headers, catalyst.headers); web(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.closeAllConnections(); server.close(); catalyst.stop(); crm.stop(); });

beforeEach((t) => {
  catalyst.tables.WebLeads.length = catalyst.tables.WebLeadRuns.length = catalyst.calls.length = 0;
  crm.Leads.length = crm.Contacts.length = crm.notes.length = crm.calls.length = 0;
  Object.assign(catalyst, { before: null, after: null });
  Object.assign(crm, { before: null, after: null, searchDelay: true });
  Object.assign(process.env, {
    ALLOWED_ORIGINS: SITE, LEADS_ADMIN_KEY: KEY,
    CRM_API_URL: crm.url, CRM_STAND_IN: 'yes', CRM_CONNECTION: '', CRM_OWNERS: '', CRM_OWNERS_BY_COUNTRY: '',
  });
  logs = [];
  clock = 0;
  // Starts shortly after midnight UTC, so that no test runs into the next day by accident.
  const base = Math.floor(realNow() / 864e5) * 864e5 + MINUTE - realNow();
  t.mock.method(Date, 'now', () => realNow() + base + clock);
  t.mock.method(console, 'error', (...args) => logs.push(JSON.stringify(args)));
  t.mock.method(console, 'log', (...args) => logs.push(JSON.stringify(args)));
});

let visitor = 0;
const person = { first_name: 'Asha', last_name: 'Example', email: 'asha@example.com', message: 'Please call me' };
const send = (body, headers = {}) => fetch(`${url}/leads`, {
  method: 'POST',
  headers: { origin: SITE, 'content-type': 'application/json', 'x-forwarded-for': `203.0.113.${++visitor}`, ...headers },
  body: typeof body === 'string' ? body : JSON.stringify(body),
});
const admin = (path, options = {}) => fetch(`${url}/admin/leads${path}`, { headers: { 'x-api-key': KEY }, ...options });
const rows = () => catalyst.tables.WebLeads;

async function work({ minutes = 0 } = {}) {
  clock += minutes * MINUTE;
  let result;
  const context = {
    catalystHeaders: catalyst.headers,
    closeWithSuccess: () => { result = 'success'; },
    closeWithFailure: () => { result = 'failure'; },
  };
  await worker({ getAllJobParams: () => ({}) }, context);
  return result;
}

test('a form becomes a lead with a note, and the copy of the personal data is removed', async () => {
  assert.equal((await send({ ...person, email: 'Asha@Example.com', company: 'Example Ltd', utm_source: 'newsletter' })).status, 200);
  assert.equal(crm.calls.length, 0, 'the visitor does not wait for CRM');
  assert.equal(await work(), 'success');
  assert.equal(crm.Leads.length, 1);
  const { id, fresh, ...lead } = crm.Leads[0];
  assert.deepEqual(lead, { First_Name: 'Asha', Last_Name: 'Example', Email: 'asha@example.com', Company: 'Example Ltd', Lead_Source: 'Web Form' });
  assert.equal(crm.notes.length, 1);
  assert.equal(crm.notes[0].Parent_Id.id, id);
  assert.match(crm.notes[0].Note_Content, /message: Please call me[^]*utm_source: newsletter/);
  assert.equal(rows()[0].status, 'done');
  assert.equal(rows()[0].payload, '{}');
});

test('a plain HTML form works and gets a page back', async () => {
  const res = await send(new URLSearchParams({ ...person, website: '' }).toString(), { 'content-type': 'application/x-www-form-urlencoded', accept: 'text/html' });
  assert.equal(res.status, 200);
  assert.match(await res.text(), /We have received your message/);
  assert.equal(rows().length, 1);
  // Our own page sends the form to its own address, whether that ends with a slash or not.
  assert.doesNotMatch(await (await fetch(url)).text(), /<form[^>]*action=/);
  const own = await fetch(`${url}/?utm_source=x`, { method: 'POST', headers: { origin: SITE, 'content-type': 'application/json' }, body: JSON.stringify({ ...person, message: 'Two' }) });
  assert.equal(own.status, 200);
  assert.equal(rows().length, 2);
});

test('the same form sent twice, or 20 times at once, creates one lead and one note', async () => {
  const answers = await Promise.all(Array.from({ length: 20 }, () => send(person)));
  assert.ok(answers.every((res) => res.status === 200));
  assert.equal(rows().length, 1);
  await work();
  assert.equal((await send(person)).status, 200);
  await work({ minutes: 60 });
  assert.equal(crm.Leads.length, 1);
  assert.equal(crm.notes.length, 1);
});

test('a second message of the same person becomes a note, while the search does not know the lead yet', async () => {
  await send(person);
  await send({ ...person, message: 'One more question' });
  await send({ last_name: 'Phone', phone: '+1 (202) 555-0123' });
  await send({ last_name: 'Phone', phone: '0012025550123', message: 'Again' });
  await work();
  assert.equal(crm.Leads.length, 2);
  assert.equal(crm.notes.length, 4);
});

test('two forms of one person that waited for more than a day make one lead, and its owner stays', async () => {
  process.env.CRM_OWNERS = '11,12';
  crm.before = () => [503, {}];
  for (const message of ['One', 'Two']) {
    await send({ ...person, message });
    await send({ last_name: 'Phone', phone: '+12025550123', message });
  }
  await work();
  crm.before = null;
  await work({ minutes: 26 * 60 });
  assert.deepEqual(crm.Leads.map((lead) => lead.Owner.id), ['11', '12']);
  assert.equal(crm.notes.length, 4);
});

test('an existing contact or lead gets the note and is not changed', async () => {
  const contact = crm.add('Contacts', { Last_Name: 'Old', Email: 'ASHA@example.com' });
  const lead = crm.add('Leads', { Last_Name: 'Old', Email: 'ben@example.com', Owner: { id: '9' } });
  const byPhone = crm.add('Leads', { Last_Name: 'Old', Phone: '+1 202 555 0123' });
  await send(person);
  await send({ last_name: 'New', email: 'ben@example.com' });
  await send({ last_name: 'New', phone: '+12025550123' });
  await work();
  assert.equal(crm.Leads.length, 2);
  assert.equal(lead.Last_Name, 'Old');
  assert.deepEqual(crm.notes.map((n) => n.Parent_Id.id), [contact.id, lead.id, byPhone.id]);
});

test('a similar record is not the same person', async () => {
  crm.add('Leads', { Last_Name: 'Other', Email: 'natasha@example.com' });
  crm.add('Leads', { Last_Name: 'Colleague', Email: 'boss@example.com', Phone: '+12025550123' });
  await send({ ...person, phone: '+12025550123' });
  await work();
  assert.equal(crm.Leads.length, 3);
  assert.equal(crm.notes[0].Parent_Id.id, crm.Leads[2].id);
});

test('a remembered lead that was converted since is not used', async () => {
  await send(person);
  await work();
  crm.Leads[0].converted = true;
  const contact = crm.add('Contacts', { Last_Name: 'Example', Email: 'asha@example.com' });
  await send({ ...person, message: 'Second' });
  await work();
  assert.equal(crm.notes[1].Parent_Id.id, contact.id);
});

test('CRM down: nothing is lost, the wait grows, and it goes through later', async () => {
  crm.before = () => [503, {}];
  assert.equal((await send(person)).status, 200);
  await work();
  assert.equal(rows()[0].status, 'waiting');
  assert.equal(rows()[0].note, 'crm_http_503');
  const calls = crm.calls.length;
  await work({ minutes: 4 });
  assert.equal(crm.calls.length, calls, 'too early for the next attempt');
  await work({ minutes: 2 });
  assert.equal(rows()[0].attempts, '2');
  crm.before = null;
  await work({ minutes: 11 });
  assert.equal(rows()[0].status, 'done');
  assert.equal(crm.Leads.length, 1);
});

test('a refused token stops the run and keeps every entry waiting', async () => {
  crm.before = () => [401, { code: 'INVALID_TOKEN' }];
  await send(person);
  await send({ ...person, email: 'ben@example.com' });
  assert.equal(await work(), 'failure');
  assert.equal(crm.calls.length, 1);
  assert.deepEqual(rows().map((r) => r.status), ['waiting', 'waiting']);
  assert.equal(rows()[0].note, 'crm_401_INVALID_TOKEN');
});

test('a lost answer to the lead or to the note does not make a second one', async () => {
  let lost = 0;
  crm.after = ({ method, path }) => (method === 'POST' && (path.endsWith('/upsert') ? !(lost & 1) && (lost |= 1) : !(lost & 2) && (lost |= 2)) ? 'drop' : undefined);
  await send(person);
  await work();
  await work({ minutes: 6 });
  await work({ minutes: 11 });
  assert.equal(lost, 3);
  assert.equal(rows()[0].status, 'done');
  assert.equal(crm.Leads.length, 1);
  assert.equal(crm.notes.length, 1);
});

test('without an email address, a lost answer needs a person', async () => {
  crm.after = ({ method, path }) => (method === 'POST' && path.endsWith('/Leads') ? 'drop' : undefined);
  await send({ last_name: 'Phone', phone: '+12025550123' });
  await work();
  crm.after = null;
  await work({ minutes: 6 });
  assert.equal(crm.Leads.length, 1, 'not inserted again');
  assert.equal(rows()[0].note, 'create_outcome_unknown');
  crm.searchDelay = false;
  await admin(`/${rows()[0].ROWID}/retry`, { method: 'POST' });
  await work({ minutes: 1 });
  assert.equal(crm.Leads.length, 1);
  assert.equal(rows()[0].status, 'done');
});

test('owners take turns, a country has its own, and a retry keeps the owner', async () => {
  Object.assign(process.env, { CRM_OWNERS: '11,12', CRM_OWNERS_BY_COUNTRY: 'IN:21|22, DE:31' });
  let down = true;
  crm.before = ({ path }) => (down && path.endsWith('/upsert') ? [503, {}] : undefined);
  for (const [i, country] of ['', '', '', 'IN', 'in', 'DE', 'FR', 'US'].entries()) {
    clock += 10;
    await send({ last_name: `Person ${i}`, email: `p${i}@example.com`, country });
  }
  await work();
  const chosen = rows().map((r) => r.owner_id);
  assert.deepEqual(chosen, ['11', '12', '11', '21', '22', '31', '12', '11']);
  down = false;
  await work({ minutes: 6 });
  assert.deepEqual(crm.Leads.map((l) => l.Owner), chosen.map((id) => ({ id })));
});

test('overlapping runs of the worker deliver every lead once', async () => {
  process.env.CRM_OWNERS = '11,12,13';
  crm.before = () => new Promise((resolve) => { setTimeout(resolve, 5); });
  for (let i = 0; i < 6; i++) await send({ last_name: 'P', email: `p${i}@example.com` });
  await Promise.all(Array.from({ length: 10 }, () => work()));
  assert.equal(crm.Leads.length, 6);
  assert.equal(crm.notes.length, 6);
  assert.deepEqual(crm.Leads.map((l) => l.Owner.id).sort(), ['11', '11', '12', '12', '13', '13']);
  assert.ok(catalyst.tables.WebLeadRuns.length >= 1);
});

test('a run that died blocks the next ones only until its lease ends', async () => {
  await send(person);
  catalyst.tables.WebLeadRuns.push({ ROWID: '5', run_key: 'run-7', run_no: '7', run_id: 'x', started_at: String(Date.now()), finished_at: '0' });
  await work();
  assert.equal(crm.calls.length, 0);
  await work({ minutes: 21 });
  assert.equal(crm.Leads.length, 1);
});

test('spam: the trap, another site, many links and too many forms', async () => {
  assert.equal((await send({ ...person, website: 'x' })).status, 200);
  assert.equal(rows().length, 0);
  assert.equal((await send(person, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await send({ ...person, message: 'http://a http://b www.c' })).status, 200);
  await work();
  assert.equal(crm.calls.length, 0);
  assert.equal(rows()[0].note, 'looks_like_spam');
  const same = { 'x-forwarded-for': '198.51.100.7' };
  const statuses = [];
  for (let i = 0; i < 6; i++) statuses.push((await send({ ...person, message: `n${i}` }, { 'x-forwarded-for': `1.2.3.${i}, 198.51.100.7` })).status);
  assert.deepEqual(statuses, [200, 200, 200, 200, 200, 429]);
  clock += 11 * MINUTE;
  assert.equal((await send({ ...person, message: 'later' }, same)).status, 200);
});

test('wrong input is refused before anything is stored', async () => {
  const wrong = [
    { ...person, last_name: ' ' }, { last_name: 'No way to reply' }, { ...person, email: 'not-an-address' }, { ...person, phone: '12' },
    { ...person, country: 'India' }, { ...person, extra: 'x' }, { ...person, message: 'x'.repeat(2001) }, { ...person, last_name: { a: 1 } },
  ];
  for (const body of wrong) assert.equal((await send(body)).status, 400, JSON.stringify(body).slice(0, 80));
  assert.equal((await send('{')).status, 400);
  assert.equal((await send('x'.repeat(40000))).status, 413);
  assert.equal((await send('x', { 'content-type': 'text/plain' })).status, 415);
  assert.equal(catalyst.calls.length, 0);
});

test('the longest form fits into the table', async () => {
  assert.equal((await send({ ...person, last_name: '"'.repeat(80), message: '"\n'.repeat(1000).trim(), company: '"'.repeat(100) })).status, 200);
});

test('Data Store trouble is an error for the visitor, never a false thank you', async () => {
  catalyst.before = ({ method, path }) => (method === 'POST' && path.endsWith('/row') ? [500, 'INTERNAL_SERVER_ERROR'] : undefined);
  assert.equal((await send(person)).status, 500);
  catalyst.before = () => [429, 'TOO_MANY_REQUESTS'];
  assert.equal((await send(person)).status, 503);
});

test('the admin page needs the key, shows the reason, and a failed entry can be tried again', async () => {
  assert.equal((await admin('', { headers: {} })).status, 401);
  assert.equal((await admin('', { headers: { 'x-api-key': 'wrong' } })).status, 401);
  crm.before = ({ path }) => (path.endsWith('/upsert')
    ? [202, { data: [{ code: 'INVALID_DATA', status: 'error', message: 'secret', details: { api_name: 'Owner' } }] }] : undefined);
  await send(person);
  assert.equal(await work(), 'failure');
  await send({ ...person, email: 'ben@example.com' });
  const { waiting, failed } = await (await admin('')).json();
  assert.equal(waiting.leads.length, 1);
  assert.equal(failed.leads[0].reason, 'crm_202_INVALID_DATA_Owner');
  assert.equal(failed.leads[0].name, 'Asha Example');
  const id = failed.leads[0].id;
  assert.equal((await admin(`/${id}/retry`, { method: 'POST', headers: {} })).status, 401);
  assert.equal((await admin(`/${id}/retry`, { method: 'POST' })).status, 200);
  crm.before = null;
  assert.equal(await work(), 'success');
  assert.equal(crm.Leads.length, 2);
  assert.equal((await admin(`/${id}/retry`, { method: 'POST' })).status, 404, 'a delivered entry is not sent again');
});

test('a short admin key keeps everything closed', async () => {
  process.env.LEADS_ADMIN_KEY = 'replace-me';
  assert.equal((await admin('', { headers: { 'x-api-key': 'replace-me' } })).status, 500);
  assert.equal((await send(person)).status, 500);
});

test('the token of the connection goes to Zoho addresses only, and never into the log', async (t) => {
  Object.assign(process.env, { CRM_STAND_IN: '', CRM_CONNECTION: 'zoho_crm' });
  await send(person);
  assert.equal(await work(), 'failure');
  assert.equal(crm.calls.length, 0, 'not to an address that is not on the list');

  process.env.CRM_API_URL = 'https://www.zohoapis.in';
  const realFetch = globalThis.fetch;
  const seen = [];
  t.mock.method(globalThis, 'fetch', (target, options) => {
    if (!String(target).startsWith('https://www.zohoapis.in')) return realFetch(target, options);
    seen.push(options.headers.Authorization);
    return realFetch(String(target).replace('https://www.zohoapis.in', crm.url), options);
  });
  assert.equal(await work(), 'success');
  assert.ok(seen.length && seen.every((value) => value === 'Zoho-oauthtoken made-up-token'));

  catalyst.before = ({ path }) => (path.startsWith('/connection-details') ? [500, 'INTERNAL_SERVER_ERROR'] : undefined);
  await send({ ...person, message: 'While the connection is broken' });
  assert.equal(await work(), 'failure');
  assert.equal(rows()[1].status, 'waiting');
  assert.doesNotMatch(logs.join('\n'), /made-up-token|secret|asha@example|Please call/);
});
