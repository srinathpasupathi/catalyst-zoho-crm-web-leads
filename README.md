# Website form to Zoho CRM leads on Catalyst by Zoho

Sends a website form to Zoho CRM as leads, with Catalyst by Zoho functions. Each form is stored first and sent to CRM by a job, so it is not lost when CRM or the access token is down.

I work on Catalyst at Zoho. This is my own example, not an official Zoho product.

**About Catalyst by Zoho:** it is an [agent-ready, full-stack cloud](https://catalyst.zoho.com/). One project brings front-end hosting, functions, app hosting, databases, file storage, sign-in, jobs, events and AI services. Coding agents can work with it through [agent skills](https://catalyst.zoho.com/catalyst-agent-skills.html), an [MCP server](https://docs.catalyst.zoho.com/en/ai-toolkit/catalyst-mcp-server/overview/) and a [CLI mode without prompts](https://docs.catalyst.zoho.com/en/ai-toolkit/ni-cli/motivation/).

What it does:

- Stores the form in Data Store before it thanks the visitor.
- Looks for the person in CRM by email address, then by phone. If there is a contact or a lead, it gets a note. If not, a new lead is created.
- Makes one lead and one note when the same form is sent twice on a day.
- Gives new leads to owners in turn, or by country. Each lead gets one owner, also after a retry.
- Puts campaign fields such as `utm_source` into the CRM fields you choose, in one file.
- Has a page that shows what waits, what failed and why, with a button to try again.

**Not tested with a real Zoho CRM account or a real Catalyst connection.** All tests, also the live ones, used a stand-in for CRM, written from the public API reference. Try it with a few made-up leads before you put it on your site.

## When CRM's own web forms are enough

Often they are. Zoho CRM has [web forms](https://help.zoho.com/portal/en/kb/crm/connect-with-customers/webforms/articles/set-up-web-forms) that need no code: you build the form, paste it into your site, and CRM creates the records. They have hidden fields, assignment rules that can work in turn, manual approval, and a captcha in the paid editions. Start there.

Use this example if you need something that you want to decide in code:

- a new message of a known person becomes a note on the existing contact or lead
- your own form, checks and answers
- your own copy that waits until CRM has taken the lead

## Status

**The CRM side ran against a stand-in only,** never against Zoho CRM.

- **Run live on Catalyst** on 25 December 2026, in the Development environment, with made-up people. The details are in [RESULTS.md](RESULTS.md):
  - 20 equal forms at once made one lead.
  - While CRM was down, six leads waited. Afterwards each was there once.
  - Answers that got lost after CRM had stored the record did not make a second lead or note.
  - 60 leads, with two jobs at once and then a cron: 60 leads, 60 notes, none twice.
- **Tested locally** with 22 automated tests on Node.js 24. They run both functions with the real `@zcatalyst` packages against small fakes of Data Store and Zoho CRM.
- **Not tested:** a real CRM account, the Catalyst connection and its token, and the Production environment.

## How it fits together

```text
Form on your site
  |  POST /leads
  v
web_leads (Advanced I/O function)      checks, stores, answers
  |                                    GET /admin: waiting and failed leads
  v
Data Store: WebLeads
  ^
  |  every 5 minutes, started by a cron
crm_worker (job function) ---> Zoho CRM, with a token from Catalyst Connections
```

| File | What is in it |
|---|---|
| `functions/web_leads/form.js` | The fields of the form and their rules |
| `functions/crm_worker/mapping.js` | Which form field goes to which CRM field |
| `functions/crm_worker/worker.js` | Who is it, who gets the lead, what happens after an error |
| `functions/crm_worker/crm.js` | All calls to Zoho CRM |

## Try the tests

You need Node.js 22 or later, and no account.

```bash
npm run setup
npm test
```

## Set it up

The quickest way is to open the folder in a coding agent and paste the prompt from [PROMPT.md](PROMPT.md). To do it yourself, you need a Catalyst project, a Zoho CRM account whose user may create leads, and the CLI (`npm install -g zcatalyst-cli`, then `catalyst login`).

1. **Create two tables** in the console under **CloudScale > Data Store**. All columns are mandatory. Set **Is Unique** now, because it [cannot be changed later](https://docs.catalyst.zoho.com/en/cloud-scale/help/data-store/columns/). Then clear all permissions of **App User** for both tables.

   `WebLeads`

   | Column | Type |
   |---|---|
   | `submission_key` | Var Char, 64, **unique** |
   | `email_key`, `phone_key`, `visitor_key` | Var Char, 64 |
   | `payload` | Text |
   | `status` | Var Char, 20 |
   | `note` | Var Char, 100 |
   | `crm_module` | Var Char, 20 |
   | `crm_id`, `owner_id` | Var Char, 30 |
   | `owner_group` | Var Char, 10 |
   | `received_at`, `next_attempt_at`, `create_started`, `note_started` | BigInt |
   | `attempts`, `turn_no` | BigInt |

   `WebLeadRuns`

   | Column | Type |
   |---|---|
   | `run_key` | Var Char, 30, **unique** |
   | `run_id` | Var Char, 36 |
   | `run_no`, `started_at`, `finished_at` | BigInt |

2. **Create a connection** to Zoho CRM under **CloudScale > Connections** ([docs](https://docs.catalyst.zoho.com/en/cloud-scale/help/connections/establish-default-connection/)). It gets a new access token when the old one runs out. These scopes are what the calls in `crm.js` need, according to the API reference:

   ```text
   ZohoCRM.modules.leads.READ
   ZohoCRM.modules.leads.CREATE
   ZohoCRM.modules.leads.WRITE
   ZohoCRM.modules.contacts.READ
   ZohoCRM.modules.notes.READ
   ZohoCRM.modules.notes.CREATE
   ZohoSearch.securesearch.READ
   ```

3. **Copy the two configs** and fill them in. Git ignores the copies.

   ```bash
   cp functions/web_leads/catalyst-config.example.json functions/web_leads/catalyst-config.json
   cp functions/crm_worker/catalyst-config.example.json functions/crm_worker/catalyst-config.json
   ```

   | Variable | Meaning |
   |---|---|
   | `ALLOWED_ORIGINS` | The sites that may send the form, such as `https://www.example.com`, with commas between them. No path |
   | `LEADS_ADMIN_KEY` | A long random value for the admin page, for example from `openssl rand -hex 32` |
   | `CRM_API_URL` | The API address of your [data centre](https://www.zoho.com/crm/developer/docs/api/v8/multi-dc.html), such as `https://www.zohoapis.eu` |
   | `CRM_CONNECTION` | The link name of the connection |
   | `CRM_OWNERS` | IDs of CRM users who get new leads in turn, such as `111,222`. If it is empty, CRM decides |
   | `CRM_OWNERS_BY_COUNTRY` | Own lists for some countries, such as `IN:333\|444,DE:555`. All other leads go to `CRM_OWNERS` |

4. **Check the fields** in `functions/crm_worker/mapping.js`. For the campaign, create fields in the Leads module, write their API names there and take away the `//`.

5. **Deploy.** The project ID is in the [General settings](https://docs.catalyst.zoho.com/en/getting-started/set-up-a-catalyst-project/general-settings/) of your project, and the org ID is part of the [console URL](https://docs.catalyst.zoho.com/en/getting-started/catalyst-organizations/).

   ```bash
   npm run setup
   catalyst init --org YOUR_ORG_ID -p YOUR_PROJECT_ID -ni
   catalyst deploy --only functions:web_leads,functions:crm_worker
   ```

6. **Start the worker every 5 minutes.** Under **Job Scheduling**, create a [job pool](https://docs.catalyst.zoho.com/en/job-scheduling/help/implementation/create-jobpool/) of type Function with more memory than `crm_worker` has, and a [pre-defined cron](https://docs.catalyst.zoho.com/en/job-scheduling/help/implementation/submit-job-predefined-cron/) for `crm_worker`. Set the retries to 0: the next run comes soon anyway.

7. **Put the form on your site.** Copy the form and its script from `functions/web_leads/form.html`, and give the form the full address, as in `action="https://YOUR_FUNCTION_URL/leads"`. The function also shows this form at its own address. To use it there, add the origin of that address to `ALLOWED_ORIGINS`.

## When something goes wrong

Open `YOUR_FUNCTION_URL/admin` and type in the admin key.

| Reason | What it means | What happens |
|---|---|---|
| `crm_no_answer`, `crm_http_5..`, `crm_bad_answer` | CRM was down or slow | Tried again after 5, 10, 20 minutes and so on, up to every 6 hours |
| `crm_401_...`, `crm_403_...` | The connection or its scopes are wrong | Stays waiting until you repair the connection |
| `crm_429...` | Too many calls to CRM | Tried again |
| `crm_202_...`, `crm_400_...` | CRM refused this lead. The code and often the field are in the reason, such as `MANDATORY_NOT_FOUND_Industry` | Failed. Change `mapping.js` or CRM, then press **Try again** |
| `create_outcome_unknown` | CRM did not answer when a lead with only a phone number was created, and a search did not find it | Failed. Look in CRM. **Try again** searches once more and creates the lead if it is not found |
| `looks_like_spam` | More than two links | Held. **Try again** sends it to CRM |

If the token cannot be had at all, the job ends as failed and the log has the reason. The leads keep waiting.

## Things that can catch you out

- **A CRM search can miss a new record.** The [API reference](https://www.zoho.com/crm/developer/docs/api/v8/search-records.html) warns about a delay after a record is created. So the worker also remembers for a day which leads it created, and creates leads with [upsert](https://www.zoho.com/crm/developer/docs/api/v8/upsert-records.html) and `duplicate_check_fields: ["Email"]`.
- **Email is checked by CRM, phone is not.** Upsert compares the email address of a lead by default. It compares a phone only if you mark that CRM field as unique. That is why a lost answer for a lead without an email address needs a person.
- **An upsert overwrites.** It is only used when no record was found. An existing record gets a note and is not changed.
- **A shared phone is not one person.** If the phone matches but the record has another email address, a new lead is created.
- **Write phone numbers with the country code.** `202 555 0123` and `+1 202 555 0123` do not match.
- **A refused lead can come with a 2xx status.** The error is then in `data[0].status`, so check that too.
- **A conditional UPDATE is not a lock; use an insert into a unique column.** Two runs of the worker at the same time would pick the same owner turn. The unique `run_key` lets only one of them work.
- **Your CRM rules still apply.** Workflows and assignment rules in CRM can change the owner after the lead was created.
- **Personal data.** After a lead is in CRM, its text is removed from `WebLeads`. Hashes of the email address and phone stay, and so do waiting and failed leads. Tell your visitors what you store, and delete old rows.
- **The spam checks are simple:** a hidden field, the allowed sites, links, and 5 forms in 10 minutes from one address. Forms that are sent at the same moment can pass that count: 12 did in the live test. A program can send any `Origin`. If you get a lot of spam, add a captcha.
- **A deploy replaces the environment variables** with the ones in `catalyst-config.json`.

## When not to use this

- The web forms of Zoho CRM do what you need. See [above](#when-crms-own-web-forms-are-enough).
- A lead has to be in CRM within seconds. Here it takes up to 5 minutes, or longer after a rush: one run takes at most 50 leads (`BATCH` in `worker.js`).
- The form takes files or payments.

## Limits

Limits of Catalyst itself that this repo mentions are defaults or what one test project showed, not fixed ceilings. Catalyst support can raise soft limits on request: write to support@zohocatalyst.com with your project, the limit and the number you need. See [Catalyst limits and how to raise them](https://github.com/srinathpasupathi/catalyst-examples/blob/main/limits.md).

## Related examples

- [catalyst-stripe-to-zoho-books](https://github.com/srinathpasupathi/catalyst-stripe-to-zoho-books): record Stripe payments and refunds once in Zoho Books
- [catalyst-crm-duplicate-phone-check](https://github.com/srinathpasupathi/catalyst-crm-duplicate-phone-check): find Zoho CRM records that share a phone number
- [catalyst-zoho-token-service](https://github.com/srinathpasupathi/catalyst-zoho-token-service): call Zoho APIs with a valid access token
- [catalyst-background-jobs](https://github.com/srinathpasupathi/catalyst-background-jobs): start long work from an API and ask for its progress

All examples, sorted by what you want to build: [catalyst-examples](https://github.com/srinathpasupathi/catalyst-examples).

## License

MIT
