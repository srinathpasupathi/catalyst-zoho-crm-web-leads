'use strict';
// A small local stand-in for the Zoho CRM calls in functions/crm_worker/crm.js, written from the public docs of the
// API v8. It is not proof of how the real service behaves. All data in it is made up.
const http = require('node:http');

async function startCrm() {
  let nextId = 5000000000001;
  const crm = {
    Leads: [], Contacts: [], notes: [], calls: [],
    searchDelay: false, // true: a new lead is not found by a search yet, as the docs warn
    before: null, // return [status, body] to refuse a call, or 'drop' to break the connection
    after: null, // return 'drop' to do the work and lose the answer
  };
  crm.add = (module, record) => {
    const saved = { id: String(nextId++), ...record };
    crm[module].push(saved);
    return saved;
  };
  const ok = (id, extra = {}) => [200, { data: [{ code: 'SUCCESS', status: 'success', message: 'record added', details: { id }, ...extra }] }];
  const lower = (value) => String(value || '').toLowerCase();

  function answer(method, url, body) {
    const path = url.pathname.replace('/crm/v8', '');
    const q = url.searchParams;
    let m;
    if (method === 'GET' && (m = /^\/(Leads|Contacts)\/search$/.exec(path))) {
      const digits = (v) => String(v || '').replace(/\D/g, '');
      const found = crm[m[1]].filter((r) => !r.converted && !(crm.searchDelay && r.fresh)
        && (q.has('email') ? lower(r.Email).includes(lower(q.get('email'))) : digits(r.Phone).endsWith(digits(q.get('phone')).slice(-10))));
      return found.length ? [200, { data: found, info: { more_records: false } }] : [204];
    }
    if (method === 'GET' && (m = /^\/(Leads|Contacts)$/.exec(path))) {
      const found = crm[m[1]].filter((r) => !r.converted && q.get('ids').split(',').includes(r.id));
      return found.length ? [200, { data: found }] : [204];
    }
    if (method === 'GET' && (m = /^\/(Leads|Contacts)\/(\d+)\/Notes$/.exec(path))) {
      const found = crm.notes.filter((n) => n.Parent_Id.id === m[2]);
      return found.length ? [200, { data: found }] : [204];
    }
    if (method === 'POST' && /^\/Leads(\/upsert)?$/.test(path)) {
      const [record] = body.data;
      for (const name of ['Last_Name', 'Company']) {
        if (!record[name]) return [202, { data: [{ code: 'MANDATORY_NOT_FOUND', status: 'error', message: `secret ${record.Email}`, details: { api_name: name } }] }];
      }
      const old = path.endsWith('upsert') && crm.Leads.find((r) => !r.converted && r.Email && lower(r.Email) === lower(record.Email));
      if (old) { Object.assign(old, record); return ok(old.id, { action: 'update', duplicate_field: 'Email' }); }
      return ok(crm.add('Leads', { ...record, fresh: true }).id, { action: 'insert' });
    }
    if (method === 'POST' && path === '/Notes') {
      const [note] = body.data;
      const parent = crm[note.Parent_Id.module.api_name].find((r) => r.id === note.Parent_Id.id);
      if (!parent) return [400, { data: [{ code: 'INVALID_DATA', status: 'error', details: {} }] }];
      crm.notes.push(note);
      return ok(String(nextId++));
    }
    throw new Error(`The fake does not know ${method} ${path}`);
  }

  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const url = new URL(req.url, 'http://local');
    const call = { method: req.method, path: url.pathname, query: url.search, headers: req.headers };
    crm.calls.push(call);
    let result = crm.before && await crm.before(call);
    if (result === 'drop') return req.socket.destroy();
    try { result ||= answer(req.method, url, chunks.length ? JSON.parse(Buffer.concat(chunks)) : null); } catch (err) { result = [500, { code: err.message }]; }
    if (crm.after && await crm.after(call) === 'drop') return req.socket.destroy();
    res.writeHead(result[0], { 'content-type': 'application/json' });
    res.end(result[1] && JSON.stringify(result[1]));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  crm.url = `http://127.0.0.1:${server.address().port}`;
  crm.stop = () => { server.closeAllConnections(); server.close(); };
  return crm;
}

module.exports = { startCrm };
