'use strict';
// The one place that says which form field goes to which CRM field.
//
// Left: a field of functions/web_leads/form.js. Right: the API name of a field of the Leads module, from
// Setup > Developer Hub > APIs and SDKs > API Names > Leads in Zoho CRM.
const LEAD_FIELDS = {
  first_name: 'First_Name',
  last_name: 'Last_Name',
  email: 'Email',
  phone: 'Phone',
  company: 'Company',
  // `country` holds a code such as IN. It is used to choose the owner, too.
  country: 'Country',

  // Campaign fields. Zoho CRM has no fields for these by default. Create them in Leads as single line fields,
  // write their API names here and take away the // in front. Until then, these values are only in the note.
  // utm_source: 'UTM_Source',
  // utm_medium: 'UTM_Medium',
  // utm_campaign: 'UTM_Campaign',
  // utm_term: 'UTM_Term',
  // utm_content: 'UTM_Content',
};

// Used for a new lead if the form has nothing for this field.
const DEFAULTS = {
  // CRM needs a company by default.
  Company: 'Not given',
  // One of the values of the Lead Source list in your CRM.
  Lead_Source: 'Web Form',
};

function toCrm(lead) {
  const record = { ...DEFAULTS };
  for (const [field, crmField] of Object.entries(LEAD_FIELDS)) {
    if (lead[field]) record[crmField] = lead[field];
  }
  return record;
}

// Every form becomes one note, on a new lead and on an existing one, so nothing that a visitor wrote is lost.
function toNote(lead) {
  return ['message', 'first_name', 'last_name', 'email', 'phone', 'company', 'country',
    'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content']
    .filter((name) => lead[name]).map((name) => `${name}: ${lead[name]}`).join('\n');
}

module.exports = { toCrm, toNote };
