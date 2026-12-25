# Setup prompt

Paste this into your coding agent, in an empty folder:

```text
Set up this website form for Zoho CRM leads in my own Catalyst by Zoho project:
https://github.com/srinathpasupathi/catalyst-zoho-crm-web-leads

1. Clone the repo. Read README.md and AGENTS.md first.
2. Ask me what I need. If the web forms of Zoho CRM can do it, tell me so, give me the link from README.md and stop.
3. Check that Node.js is version 22 or later. Run "npm run setup" and "npm test". Stop if a test fails.
4. Ask me which fields my form has, who gets new leads (in turn, by country, or as CRM decides), and which CRM fields hold the campaign. Change form.js, form.html, mapping.js and the tests together, and run the tests again.
5. Check that the Catalyst CLI is installed and that I am logged in ("catalyst whoami"). If not, tell me what to run. Do not ask me for a password.
6. Show me my Catalyst projects ("catalyst project:list") and ask which one to use. Do not pick one yourself.
7. Walk me through the two tables: every column with its type, all mandatory, submission_key and run_key unique, and no permissions for App User. Create them for me only if you have a tool for it, and show me the columns first.
8. Guide me through the Zoho CRM connection in the Catalyst console, with the scopes from README.md.
9. Copy both catalyst-config.example.json files to catalyst-config.json in the same folders. Fill in what I tell you. I will put LEADS_ADMIN_KEY in myself. Do not ask for it in this chat, and do not commit these files.
10. Run "catalyst init" for the project I chose and keep the catalyst.json from the repo. Show me what will be deployed and wait for my yes. Then run "catalyst deploy --only functions:web_leads,functions:crm_worker".
11. Guide me through the job pool and the cron, every 5 minutes, with 0 retries.
12. Help me send a made-up lead. Check with me in CRM that there is one lead with one note. Send the same form again, and then another message with the same email address. There must still be one lead, now with two notes.
13. Show me the admin page, and tell me what its reasons mean.
```
