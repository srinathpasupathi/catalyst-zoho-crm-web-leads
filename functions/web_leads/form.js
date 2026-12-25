'use strict';
// The fields of the form and their rules. Knows nothing about Catalyst or CRM.
// Which CRM field each one goes to is in functions/crm_worker/mapping.js.

class InputError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// The spam trap. The page hides this field, so mostly bots fill it in.
const TRAP = 'website';

// Keep each length at or below the length of the CRM field.
const FIELDS = {
  first_name: { max: 40 },
  last_name: { max: 80, required: true },
  email: { max: 100 },
  phone: { max: 30 },
  company: { max: 100 },
  country: { max: 2 },
  message: { max: 2000 },
  utm_source: { max: 100 },
  utm_medium: { max: 100 },
  utm_campaign: { max: 100 },
  utm_term: { max: 100 },
  utm_content: { max: 100 },
};

const bad = (message) => new InputError(400, 'invalid_input', message);

const text = (value) => value.toWellFormed().normalize('NFC').replace(/\r\n?/g, '\n')
  // Control characters except tab and new line, and marks that reverse the text direction.
  .replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g, '').trim();

const EMAIL = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[a-z0-9-]+(\.[a-z0-9-]+)+$/;

function clean(input) {
  const lead = {};
  for (const name of Object.keys(input)) {
    if (name !== TRAP && !Object.hasOwn(FIELDS, name)) throw bad('The form has an unknown field');
  }
  for (const [name, { max, required }] of Object.entries(FIELDS)) {
    const given = input[name] ?? '';
    if (typeof given !== 'string') throw bad(`${name} must be text`);
    const value = text(given);
    if (required && !value) throw bad(`Please fill in ${name}`);
    if (value.length > max) throw bad(`${name} can have ${max} characters at most`);
    if (value) lead[name] = value;
  }
  if (lead.email) {
    lead.email = lead.email.toLowerCase();
    if (!EMAIL.test(lead.email)) throw bad('This is not an email address');
  }
  if (lead.phone) {
    // "+1 (202) 555-0123" and "0012025550123" become "+12025550123".
    lead.phone = lead.phone.replace(/[\s().\/-]/g, '').replace(/^00/, '+');
    if (!/^\+?\d{6,15}$/.test(lead.phone)) throw bad('This is not a phone number');
  }
  if (lead.country) {
    lead.country = lead.country.toUpperCase();
    if (!/^[A-Z]{2}$/.test(lead.country)) throw bad('country must be a two-letter code');
  }
  if (!lead.email && !lead.phone) throw bad('Please give an email address or a phone number');
  return lead;
}

const isTrapped = (input) => String(input[TRAP] ?? '').trim() !== '';
const linkCount = (lead) => (Object.values(lead).join('\n').match(/https?:\/\/|www\./gi) || []).length;

module.exports = { InputError, clean, isTrapped, linkCount };
