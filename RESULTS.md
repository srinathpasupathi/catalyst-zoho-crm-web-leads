# Test results

Measured on 25 December 2026 in the Development environment of a Catalyst project in the India data center, with Node.js 24 functions. All people were made up, with addresses at example.com.

**The CRM side ran against a stand-in only.** It was a second function in the same project that answered the Zoho CRM paths this example calls, written from the public API reference. No Zoho CRM account and no Catalyst connection were used, so nothing here shows how the real CRM behaves. The stand-in could refuse a call, lose the answer after it had stored the record, answer slowly, or find new records late.

What was different in the test copy: for the tests with many forms, one address could send 290 forms in 10 minutes and not 5. Most runs of the worker were started by a test function that ran the same worker code, waited 8 seconds for CRM, and could move the clock forward to skip the waiting times. The runs under "As a real job" used `crm_worker` itself.

## The same form, and the same person

| Test | Result |
|---|---|
| 20 equal forms at once | 1 row, later 1 lead. 15 calls got "thank you", 5 got 429 from Catalyst before the code ran |
| Two messages of one person while the search does not find the new lead yet, by email and by phone | 1 lead and 2 notes for each person |
| The same, after the forms had waited for 26 hours | 1 lead and 2 notes for each person, after a fix (see below) |
| Contact with this email address exists | Note on the contact, no lead, contact not changed |
| Lead with this email address exists | Note on the lead, no second lead, its owner not changed |
| Contact with this phone number, form without an email address | Note on the contact |
| Contact with this phone number, form with another email address | New lead |

## CRM is down

Six forms, four with an email address and two with only a phone number:

| CRM answers | Leads in CRM | Rows |
|---|---|---|
| 500, two runs | 0 | 6 waiting |
| 401 | 0 | 6 waiting. The run stopped after the first lead |
| 429 | 0 | 6 waiting. The run stopped after the first lead |
| Normally again | 6 leads, 6 notes, none twice | 6 done |

## An answer gets lost

CRM stored the record, but the worker did not get the answer.

| What was lost | After the next run |
|---|---|
| New lead with an email address, empty answer | 1 lead, 1 note |
| The same with a 502 page, and the search finds it late | 1 lead, 1 note. The second upsert updated the lead |
| New lead, answer after 12 seconds | 1 lead, 1 note |
| Note | 1 note |
| New lead with only a phone number, the search finds it | 1 lead, 1 note |
| The same, but the search does not find it | 1 lead, row failed with `create_outcome_unknown`. After **Try again**, with the search working: still 1 lead, now with its note |

## As a real job

- **60 leads, two jobs at once.** One job delivered 50 leads in 39 seconds, which is the most that one run takes. The other ended after half a second, because a run was active. Ten more runs that were started in the meantime did nothing either.
- **A cron every minute** took the last 10 leads. In CRM: 60 leads, 60 notes, none twice. The next cron run took a form that was sent from a browser. The cron was deleted afterwards.
- **Owners.** The 25 leads in the general list went to three owners strictly in turn, 1 to 25 without a gap. So did the 12 leads of a country with two owners. For all 50 leads of the first job, the owner in CRM was the one in the table.
- **CRM refuses the token (401).** The job ended as failed and the lead stayed waiting.

## The form

| Request | Result |
|---|---|
| No `Origin`, or another site | 403 |
| Hidden field filled in | "Thank you", nothing stored |
| No last name, no email address and phone, unknown field, bad JSON | 400 |
| `text/plain` | 415 |
| Body of 40 KB | 413 |
| Sixth form in 10 minutes, one after the other | 429 |
| The same with a made-up `X-Forwarded-For`, `X-Real-IP` or `Forwarded` | 429 |
| 12 different forms at the same moment | **All 12 stored.** The next one got 429 |
| Three links in the message | Held as `looks_like_spam`, not sent to CRM. **Try again** released it |
| Admin list or **Try again** without the key, or with a wrong key | 401 |
| **Try again** for a lead that is done | 404 |

Messages of 2,000 characters arrived complete, once with Japanese characters and once with only quotes and backslashes. So did a message with SQL, HTML, an emoji and a formula, and the names `null` and `O'Brien <b>"x"`.

## In a browser

The form was opened without a slash at the end of the address, with campaign fields in the address, and sent. The note in CRM had the fields. The form was looked at on a desktop in light mode and at 375 pixels in dark mode. Nothing was wider than the screen.

The admin page was filled with made-up answers inside the browser, so no key was typed in. It showed HTML in a name as text, and **Try again** called the right address. The API behind it was tested with the key, by script.

## Logs

The newest 100 log lines of `web_leads` had only the start line of Catalyst. The log of `crm_worker` had counts, row IDs and codes, such as `Will try again 105... crm_401_INVALID_TOKEN`. No name, address, phone number, message or key was in the lines that were read. No token was in use, so this says nothing about tokens.

## Bugs that this found

1. **Two leads for one person after a long outage.** The worker remembered the leads of the last 24 hours by the time of the form. If the forms had waited longer than that, it did not find the lead that it had created a moment before. With a phone number only, this made a second lead. With an email address, the upsert overwrote the first lead. Now it goes by the time when the lead was created.
2. **The form broke without a slash at the end of the address.** It sent to `leads` next to the function, not inside it. Now the form of the function goes to its own address.
3. **The admin page broke with a slash at the end.** It now works both ways.

The first two have a test. The test for the first one fails with the old code. Without the lock between runs, two other tests fail.
