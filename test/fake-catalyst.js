'use strict';
// A small local server that answers the Catalyst calls of this repo, so the tests run the real @zcatalyst packages
// without a project. It follows the rules that the code relies on. It is not a full Data Store.
const http = require('node:http');

const text = (max, unique = false) => ({ max, unique });
const int = { int: true };

// The two tables from the README. Every column is mandatory.
const SCHEMA = {
  WebLeads: {
    submission_key: text(64, true), email_key: text(64), phone_key: text(64), visitor_key: text(64),
    payload: text(10000), received_at: int, status: text(20), note: text(100), attempts: int, next_attempt_at: int,
    crm_module: text(20), crm_id: text(30), owner_group: text(10), owner_id: text(30), turn_no: int, create_started: int, note_started: int,
  },
  WebLeadRuns: { run_key: text(30, true), run_no: int, run_id: text(36), started_at: int, finished_at: int },
};

const fail = (status, code) => Object.assign(new Error(code), { status, code });

async function startCatalyst() {
  let nextId = 17000000000001n;
  const fake = {
    tables: { WebLeads: [], WebLeadRuns: [] }, calls: [],
    connection: { Authorization: 'Zoho-oauthtoken made-up-token' },
    before: null, // return [status, code] to refuse a call
    after: null, // return 'drop' to do the work and lose the answer
  };

  function check(table, row, self) {
    for (const [column, value] of Object.entries(row)) {
      if (column === 'ROWID') continue;
      const rule = SCHEMA[table][column];
      if (!rule) throw fail(400, 'INVALID_COLUMN');
      if (value === '' || value === null) throw fail(400, 'MANDATORY');
      if (rule.int ? !/^\d{1,19}$/.test(String(value)) : String(value).length > rule.max) throw fail(400, 'INVALID_INPUT');
      if (rule.unique && fake.tables[table].some((r) => r !== self && r[column] === String(value))) throw fail(409, 'DUPLICATE_VALUE');
    }
    if (!self) for (const column of Object.keys(SCHEMA[table])) if (row[column] === undefined) throw fail(400, 'MANDATORY');
  }
  // Values come back as text, the way numbers do.
  const asText = (row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, String(v)]));

  function query(zcql) {
    const m = /^SELECT (.+?) FROM (\w+) WHERE (.+?)(?: ORDER BY (\w+) (ASC|DESC))?(?: LIMIT (\d+),(\d+))?$/.exec(zcql);
    if (!m) throw new Error(`The fake does not understand: ${zcql}`);
    const [, columns, table, where, order, direction, first = '1', count = '300'] = m;
    if (Number(first) < 1 || Number(count) > 300) throw fail(400, 'ZCQL_ERROR');
    const conditions = where.split(' AND ').map((part) => {
      const c = /^(\w+) (=|!=|>=|<=|>) (?:'([^']*)'|(\d+))$/.exec(part);
      if (!c || !(c[1] === 'ROWID' || SCHEMA[table][c[1]])) throw new Error(`The fake does not understand: ${part}`);
      return [c[1], c[2], c[3] === undefined ? BigInt(c[4]) : c[3].toLowerCase()];
    });
    if (conditions.length > 5) throw fail(400, 'ZCQL_ERROR');
    const rows = fake.tables[table].filter((row) => conditions.every(([column, op, value]) => {
      const own = typeof value === 'string' ? row[column].toLowerCase() : BigInt(row[column]);
      return { '=': own === value, '!=': own !== value, '>=': own >= value, '<=': own <= value, '>': own > value }[op];
    }));
    if (order) rows.sort((a, b) => Number(BigInt(a[order]) - BigInt(b[order])) * (direction === 'DESC' ? -1 : 1));
    return rows.slice(first - 1, first - 1 + Number(count))
      .map((row) => ({ [table]: Object.fromEntries(columns.split(', ').map((c) => [c, row[c]])) }));
  }

  function answer(method, path, body) {
    if (path === '/query') return query(body.query);
    if (path.startsWith('/connection-details?')) return { headers: fake.connection, parameters: {} };
    const [, table] = /^\/table\/(\w+)\/row$/.exec(path) || [];
    const [input] = body;
    if (method === 'POST') {
      check(table, input);
      const row = { ...asText(input), ROWID: String(nextId++) };
      fake.tables[table].push(row);
      return [row];
    }
    const row = fake.tables[table].find((r) => r.ROWID === String(input.ROWID));
    if (!row) return [];
    check(table, input, row);
    return [Object.assign(row, asText(input))];
  }

  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString();
    const call = { method: req.method, path: req.url.replace('/baas/v1/project/1', ''), raw };
    fake.calls.push(call);
    let status = 200;
    let data;
    try {
      const refused = fake.before && await fake.before(call);
      if (refused) throw fail(...refused);
      data = answer(call.method, call.path, raw && JSON.parse(raw));
    } catch (err) {
      status = err.status || 400;
      data = { error_code: err.code || 'FAKE_ERROR', message: `secret ${err.message}` };
    }
    if (fake.after && await fake.after(call) === 'drop') return req.socket.destroy();
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ status: status < 300 ? 'success' : 'failure', data }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  // The SDK reads this variable for its API address.
  process.env.X_ZOHO_CATALYST_CONSOLE_URL = `http://127.0.0.1:${server.address().port}`;
  fake.stop = () => { server.closeAllConnections(); server.close(); };
  // What Catalyst puts on a request or a job context for a caller who is not signed in.
  fake.headers = {
    'x-zc-projectid': '1', 'x-zc-project-key': 'k', 'x-zc-environment': 'Development',
    'x-zc-admin-cred-type': 'token', 'x-zc-admin-cred-token': 'fake-admin-token', 'x-zc-user-type': 'user',
  };
  return fake;
}

module.exports = { startCatalyst };
