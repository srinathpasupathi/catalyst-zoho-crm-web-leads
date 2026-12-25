'use strict';
// Routes. Takes the form of a visitor, stores it, and serves the page for the site owner.
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { createHash, createHmac, randomUUID, timingSafeEqual } = require('node:crypto');
const { InputError, clean, isTrapped, linkCount } = require('./form');
const open = require('./store');

const page = (name) => readFileSync(join(__dirname, name), 'utf8');
const FORM_PAGE = page('form.html');
const ADMIN_PAGE = page('admin.html');
const MAX_BODY_BYTES = 32 * 1024;
const PER_VISITOR = { max: 5, minutes: 10 };
const MAX_LINKS = 2;
const DAY = 24 * 60 * 60 * 1000;

module.exports = async (req, res) => {
  const wantsPage = String(req.headers.accept || '').includes('text/html');
  try {
    const path = new URL(req.url, 'http://local').pathname.replace(/\/+$/, '') || '/';
    const route = `${req.method} ${path}`;
    if (route === 'GET /') return sendPage(res, 200, FORM_PAGE);
    if (route === 'GET /admin') return sendPage(res, 200, ADMIN_PAGE);
    // The form on our own page has no action, so it comes to '/'. A relative one breaks without a slash at the end of the address.
    if (route === 'POST /leads' || route === 'POST /') {
      await submit(req);
      if (!wantsPage) return sendJson(res, 200, { ok: true });
      return sendPage(res, 200, message('Thank you', 'We have received your message.'));
    }
    if (route === 'GET /admin/leads') {
      checkAdmin(req);
      return sendJson(res, 200, await (await open(req)).overview());
    }
    const [, id] = /^POST \/admin\/leads\/(\d{1,19})\/retry$/.exec(route) || [];
    if (id) {
      checkAdmin(req);
      if (!await (await open(req)).retry(id, Date.now())) throw new InputError(404, 'not_open', 'This entry is not waiting and has not failed');
      return sendJson(res, 200, { ok: true });
    }
    throw new InputError(404, 'not_found', 'There is nothing here');
  } catch (err) {
    let known = err instanceof InputError ? err : null;
    // Catalyst can refuse a call when too many run at once. The visitor can try again.
    if (!known && err?.statusCode === 429) known = new InputError(503, 'busy', 'Too busy. Please try again in a moment');
    // SDK errors are often plain objects. Log chosen fields only, never the whole error or the form.
    if (!known) console.error('web_leads failed', { code: err?.code || err?.name, status: err?.statusCode });
    const { status, code, message: text } = known || new InputError(500, 'internal', 'Something went wrong. Please try again');
    if (wantsPage) return sendPage(res, status, message(text, 'Use the back button of your browser to return to the form.'));
    return sendJson(res, status, { ok: false, error: code, message: text });
  }
};

async function submit(req) {
  const secret = adminKey();
  const allowed = String(process.env.ALLOWED_ORIGINS || '').split(',').map((o) => o.trim());
  if (!allowed.includes(req.headers.origin)) throw new InputError(403, 'origin_not_allowed', 'This site may not send this form');
  const input = await readBody(req);
  // A bot gets the normal answer, so it does not learn that it was noticed.
  if (isTrapped(input)) return;
  const lead = clean(input);

  const now = Date.now();
  const ip = String(req.headers['x-forwarded-for'] || '').split(',').at(-1).trim();
  // A keyed hash, so the table does not hold a list of IP addresses.
  const visitor = createHmac('sha256', secret).update(ip || randomUUID()).digest('hex');
  const store = await open(req);
  if (await store.countRecent(visitor, now - PER_VISITOR.minutes * 60 * 1000, PER_VISITOR.max) >= PER_VISITOR.max) {
    throw new InputError(429, 'too_many', 'Too many forms from here. Please try again in 10 minutes');
  }
  const suspicious = linkCount(lead) > MAX_LINKS;
  await store.save({
    // The same answers on the same day are one submission: a double click, a reload, a lost answer.
    submission_key: hash('form', Math.floor(now / DAY), lead),
    // The worker finds earlier forms of the same person with these.
    email_key: lead.email ? hash('email', lead.email) : 'none',
    phone_key: lead.phone ? hash('phone', lead.phone) : 'none',
    visitor_key: visitor,
    payload: JSON.stringify(lead),
    received_at: now,
    // Held, not thrown away: a person can release it on the admin page.
    status: suspicious ? 'failed' : 'waiting',
    note: suspicious ? 'looks_like_spam' : 'none',
    attempts: 0,
    next_attempt_at: now,
    crm_module: 'none',
    crm_id: '0',
    owner_group: 'none',
    owner_id: '0',
    turn_no: 0,
    create_started: 0,
    note_started: 0,
  });
}

const hash = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');

function adminKey() {
  const key = process.env.LEADS_ADMIN_KEY;
  // Without a real key everything stays closed.
  if (!key || key.length < 32) throw new Error('Set LEADS_ADMIN_KEY to at least 32 characters');
  return key;
}

function checkAdmin(req) {
  const digest = (value) => createHash('sha256').update(String(value)).digest();
  if (!timingSafeEqual(digest(req.headers['x-api-key']), digest(adminKey()))) throw new InputError(401, 'unauthorized', 'Wrong key');
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= MAX_BODY_BYTES) chunks.push(chunk);
  }
  if (size > MAX_BODY_BYTES) throw new InputError(413, 'too_large', 'The form is too large');
  const text = Buffer.concat(chunks).toString('utf8');
  const type = String(req.headers['content-type'] || '');
  if (/^application\/x-www-form-urlencoded\b/i.test(type)) return Object.fromEntries(new URLSearchParams(text));
  if (!/^application\/json\b/i.test(type)) throw new InputError(415, 'bad_type', 'Send a form or JSON');
  try {
    const body = JSON.parse(text);
    if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  } catch { /* answered below */ }
  throw new InputError(400, 'bad_json', 'The body must be a JSON object');
}

const HEADERS = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };

function sendJson(res, status, body) {
  res.writeHead(status, { ...HEADERS, 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function sendPage(res, status, html) {
  const nonce = randomUUID();
  res.writeHead(status, {
    ...HEADERS,
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
  });
  res.end(html.replaceAll('NONCE', nonce));
}

// Only fixed texts of this file and of form.js get in here, never what a visitor typed.
const message = (title, text) => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title><style>:root{color-scheme:light dark}body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem}</style>
<h1>${title}</h1><p>${text}</p></html>`;
