# Notes for coding agents

Catalyst by Zoho is an agent-ready, full-stack cloud. This example uses only some of its services. Before you add a feature, look at the [list of services](https://github.com/srinathpasupathi/catalyst-examples/blob/main/guides/what-is-catalyst-by-zoho.md) and pick the one that fits.

Website form to Zoho CRM leads on Catalyst by Zoho: an Advanced I/O function, a job function, two Data Store tables.

## Layout

- `functions/web_leads`: `index.js` has the routes, `form.js` the fields and rules, `store.js` all SDK calls. `form.html` and `admin.html` are the pages.
- `functions/crm_worker`: `worker.js` has the rules, `crm.js` all Zoho CRM calls, `mapping.js` the CRM field names, `settings.js` the environment, `store.js` all SDK calls.
- `test/fake-catalyst.js`, `test/fake-crm.js`: local stand-ins. They know only what this repo uses.

## Commands

```bash
npm run setup    # npm ci in both functions, Node.js 22 or later
npm test         # no account needed
catalyst deploy --only functions:web_leads,functions:crm_worker   # ask the user first
```

Never pick an organization or project for the user.

## Common changes

- **New form field:** add it to `FIELDS` in `form.js`, to the form, to `LEAD_FIELDS` and `toNote` in `mapping.js`, and to a test. All fields together must fit into 10,000 characters of JSON.
- **CRM field:** use the API name, not the label. Keep the length in `form.js` at or below the length in CRM.
- **Try it without CRM:** set `CRM_STAND_IN` to `yes` and `CRM_API_URL` to your stand-in. Then no token is asked for or sent. Never use this in Production.

## States of a row in WebLeads

- `waiting`: the worker takes it when `next_attempt_at` is reached.
- `failed`: a person has to look. The reason is in `note`.
- `done`: the note is in CRM, and `payload` is `{}`.
- `crm_id` is `0` until the record is known. After that, only the note is missing.
- `create_started` and `note_started` are written before the call to CRM, because its answer can get lost.

## Zoho CRM API v8

From the public reference, not tested with a real account:

- `GET /crm/v8/Leads/search?email=` and `?phone=` search all fields of that kind. 204 means nothing found. The index can be late for new records.
- `POST /crm/v8/Leads/upsert` with `duplicate_check_fields: ["Email"]` updates the lead with this address or creates one.
- `POST /crm/v8/Notes` needs `Parent_Id: { module: { api_name }, id }` and `Note_Content`.
- Errors for one record are in `data[0]`, with `status: "error"`, also when the HTTP status is 2xx.
- The search leaves out converted leads by default. The contact is then found instead.

## Catalyst rules this code relies on

- `zcAuth.init(req, { scope: 'admin' })` in a function, `zcAuth.init(context, { scope: 'admin' })` in a job. Always name the scope.
- Always pass the app to the service class, so calls run with the scope you chose.
- A conditional UPDATE is not a lock; use an insert into a unique column.
- The SDK sends a write again after a broken connection, so `DUPLICATE_VALUE` can be about your own row.
- Numbers come back as text, and a `ROWID` stays text. `LIMIT` starts at 1. A SELECT gives at most 300 rows by default.
- `API_KEY` is a reserved name for an environment variable.

## Do not change

- Do not answer the visitor before the row is stored, and do not call CRM from `web_leads`.
- Do not remove the unique columns `submission_key` and `run_key`.
- Do not work on two leads at once. The owner turns and "one lead for one person" depend on the order.
- Keep the lease (20 minutes) longer than a job can run (15 minutes by default).
- Do not look for recent leads by `received_at`. Forms can wait for days while CRM is down, so `create_started` is what counts.
- Do not give the form in `form.html` a relative `action`. It breaks when the address of the function has no slash at the end.
- Do not create a lead when the answer to a search was an error or not understood. Only 204 or a list without a match means "not found".
- Do not insert a lead without an email address again when `create_started` is set.
- Do not change a record that was found. Add a note.
- Do not send the token to an address outside the list in `settings.js`.
- Do not log a form, a token, an SDK error or the message of a CRM error. Log codes only.
- Do not put a value into ZCQL without one of the checks at the top of each `store.js`.

## Limits

- **Catalyst limits are defaults.** Do not tell the user that a limit makes something impossible. Catalyst support can raise soft limits on request (support@zohocatalyst.com). [Details](https://github.com/srinathpasupathi/catalyst-examples/blob/main/limits.md).
