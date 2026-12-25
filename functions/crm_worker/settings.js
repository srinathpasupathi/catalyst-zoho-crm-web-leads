'use strict';

// An error in the settings. Its message is safe to log.
class SettingsError extends Error {}

// The API address of each data centre. The access token is only sent to one of these.
// https://www.zoho.com/crm/developer/docs/api/v8/multi-dc.html
const HOSTS = ['www.zohoapis.com', 'www.zohoapis.eu', 'www.zohoapis.in', 'www.zohoapis.com.au', 'www.zohoapis.jp',
  'www.zohoapis.ca', 'www.zohoapis.sa', 'www.zohoapis.ae', 'www.zohoapis.com.cn'].map((host) => `https://${host}`);

function ownerIds(text, name) {
  const ids = String(text || '').split(/[,|]/).map((id) => id.trim()).filter(Boolean);
  if (ids.some((id) => !/^\d{1,25}$/.test(id))) throw new SettingsError(`${name} must have CRM user IDs in it`);
  return ids;
}

function readSettings(env) {
  const apiUrl = String(env.CRM_API_URL || '').trim().replace(/\/+$/, '');
  // For a trial without a CRM account: any address, and no token is asked for or sent.
  const standIn = env.CRM_STAND_IN === 'yes';
  if (!standIn && !HOSTS.includes(apiUrl)) throw new SettingsError('CRM_API_URL is not a Zoho API address');
  if (standIn && !URL.canParse(apiUrl)) throw new SettingsError('CRM_API_URL is not an address');

  const connection = String(env.CRM_CONNECTION || '').trim();
  if (!standIn && !/^(?!replace-me$)[\w-]{1,100}$/.test(connection)) throw new SettingsError('CRM_CONNECTION is missing');

  // "IN:111|222, DE:333"
  const byCountry = Object.create(null);
  for (const part of String(env.CRM_OWNERS_BY_COUNTRY || '').split(',').map((p) => p.trim()).filter(Boolean)) {
    const [, country, ids] = /^([A-Z]{2}):(.+)$/.exec(part) || [];
    if (!country) throw new SettingsError('CRM_OWNERS_BY_COUNTRY must look like IN:111|222,DE:333');
    byCountry[country] = ownerIds(ids, 'CRM_OWNERS_BY_COUNTRY');
  }
  return { apiUrl, standIn, connection, owners: { inTurn: ownerIds(env.CRM_OWNERS, 'CRM_OWNERS'), byCountry } };
}

module.exports = { readSettings, SettingsError };
