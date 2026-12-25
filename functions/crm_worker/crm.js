'use strict';
// All Zoho CRM calls of this repo. Written from the public docs of the CRM API v8:
//   search  https://www.zoho.com/crm/developer/docs/api/v8/search-records.html
//   upsert  https://www.zoho.com/crm/developer/docs/api/v8/upsert-records.html
//   insert  https://www.zoho.com/crm/developer/docs/api/v8/insert-records.html
//   notes   https://www.zoho.com/crm/developer/docs/api/v8/create-notes.html

const TIMEOUT_MS = 20 * 1000;

// kind says what the worker does next:
//   retry   no clear answer, or the problem may pass. Look again later.
//   stop    every other call would fail as well. End this run.
//   refused CRM said no to this one. A person has to look.
class CrmError extends Error {
  constructor(kind, reason) {
    super(reason);
    this.kind = kind;
    this.reason = reason;
  }
}

function makeCrm({ apiUrl, authHeaders, timeoutMs = TIMEOUT_MS }) {
  async function call(method, path, body) {
    let status;
    let text;
    try {
      const res = await fetch(`${apiUrl}/crm/v8${path}`, {
        method,
        redirect: 'error', // the token must not follow a redirect to another address
        signal: AbortSignal.timeout(timeoutMs),
        headers: { ...authHeaders, ...(body && { 'content-type': 'application/json' }) },
        body: body && JSON.stringify(body),
      });
      status = res.status;
      text = await res.text();
    } catch {
      // The original error is not passed on: it can quote a header. CRM may have done the work.
      throw new CrmError('retry', 'crm_no_answer');
    }
    if (status === 204) return []; // nothing found
    if (status === 408 || status >= 500) throw new CrmError('retry', `crm_http_${status}`);
    let json;
    try { json = JSON.parse(text); } catch { json = null; }
    // Only the code and the field name are kept. The message can hold what the visitor typed.
    const word = (value) => (/^\w{1,40}$/.test(String(value ?? '')) ? String(value) : '');
    const first = Array.isArray(json?.data) ? json.data[0] : undefined;
    const problem = first?.status === 'error' ? first : json;
    const reason = ['crm', status, word(problem?.code), word(problem?.details?.api_name)].filter(Boolean).join('_').slice(0, 100);
    if (status === 401 || status === 403 || status === 429) throw new CrmError('stop', reason);
    if (status >= 400 || first?.status === 'error') throw new CrmError('refused', reason);
    if (!Array.isArray(json?.data)) throw new CrmError('retry', 'crm_bad_answer');
    return json.data;
  }

  const idOf = (value) => {
    // Not the same as "nothing found", so do not go on and create a lead.
    if (!/^\d{1,25}$/.test(String(value))) throw new CrmError('retry', 'crm_bad_answer');
    return String(value);
  };
  const saved = ([row]) => idOf(row?.details?.id);

  const digits = (value) => String(value || '').replace(/\D/g, '').replace(/^00/, '');
  const emails = (record) => [record.Email, record.Secondary_Email].filter(Boolean).map((e) => String(e).toLowerCase());

  return {
    // The record of this person, or null. A contact wins over a lead, an email address over a phone number.
    async findPerson({ email, phone }) {
      const tries = [
        email && ['Contacts', 'email', email], email && ['Leads', 'email', email],
        phone && ['Contacts', 'phone', phone], phone && ['Leads', 'phone', phone],
      ].filter(Boolean);
      for (const [module, by, value] of tries) {
        const records = await call('GET', `/${module}/search?${by}=${encodeURIComponent(value)}`);
        // Compare here as well. Do not put one person's message on the record of another.
        const match = records.find((record) => (by === 'email'
          ? emails(record).includes(email)
          // Offices and families share a phone. With another email address it is another person.
          : [record.Phone, record.Mobile].some((p) => digits(p) === digits(phone))
            && (!email || !emails(record).length)));
        if (match) return { module, id: idOf(match.id) };
      }
      return null;
    },

    // Is this record still there? A converted or deleted lead is not in this list.
    async exists({ module, id }) {
      return (await call('GET', `/${module}?ids=${idOf(id)}&fields=id`)).some((record) => String(record.id) === id);
    },

    // With an email address: upsert, so a repeated call finds its own lead even while the search does not know it yet.
    // Without one, CRM has nothing to compare, and this is a plain insert.
    async createLead(record) {
      if (!record.Email) return saved(await call('POST', '/Leads', { data: [record] }));
      return saved(await call('POST', '/Leads/upsert', { data: [record], duplicate_check_fields: ['Email'] }));
    },

    hasNote: async ({ module, id }, title) => (await call('GET', `/${module}/${idOf(id)}/Notes?fields=Note_Title`))
      .some((note) => note.Note_Title === title),

    addNote: ({ module, id }, title, content) => call('POST', '/Notes', {
      data: [{ Parent_Id: { module: { api_name: module }, id: idOf(id) }, Note_Title: title, Note_Content: content }],
    }),
  };
}

module.exports = { makeCrm, CrmError };
