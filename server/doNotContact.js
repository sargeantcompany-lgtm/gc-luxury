// Do-not-contact list: mobiles of people who said no or STOP.
// Uploads and new contacts are checked against it by mobile (any format).
// Never log phone numbers.
const { query } = require("./db");
const { normalisePhone } = require("./dealMaker/logic");

const phoneKey = (phone) => normalisePhone(phone);

// Set of phone keys on the list (small table, fine to load whole).
async function blockedKeys(db = { query }) {
  const r = await db.query("SELECT phone_key FROM do_not_contact_numbers");
  return new Set(r.rows.map((row) => row.phone_key));
}

async function isBlocked(phone, db = { query }) {
  const key = phoneKey(phone);
  if (!key) return false;
  const r = await db.query("SELECT 1 FROM do_not_contact_numbers WHERE phone_key = $1", [key]);
  return r.rowCount > 0;
}

// Adds a number, then takes that mobile off every Working List list.
// The removed rows' details are kept on the do-not-contact entry.
async function addAndRemove(client, { phone, name = "", reason = "", source = "" }) {
  const key = phoneKey(phone);
  if (key.length < 8) throw Object.assign(new Error("Enter a valid mobile number."), { status: 400 });
  const rows = (await client.query(
    "SELECT id, name, details, list_name FROM working_list_people WHERE gc_phone_key(phone) = $1",
    [key]
  )).rows;
  const saved = rows.map((r) => `${r.list_name}: ${r.details || ""}`.trim()).join("\n");
  const entry = await client.query(`
    INSERT INTO do_not_contact_numbers (phone_key, phone, name, reason, source, saved_details)
    VALUES ($1, $2, $3, $4, $5, $6)
    ON CONFLICT (phone_key) DO UPDATE
    SET name = CASE WHEN EXCLUDED.name = '' THEN do_not_contact_numbers.name ELSE EXCLUDED.name END,
        reason = CASE WHEN EXCLUDED.reason = '' THEN do_not_contact_numbers.reason ELSE EXCLUDED.reason END,
        source = CASE WHEN EXCLUDED.source = '' THEN do_not_contact_numbers.source ELSE EXCLUDED.source END,
        saved_details = CASE WHEN EXCLUDED.saved_details = '' THEN do_not_contact_numbers.saved_details
                             ELSE EXCLUDED.saved_details END
    RETURNING id
  `, [key, String(phone).trim(), String(name || rows[0]?.name || "").trim().slice(0, 200),
      String(reason).trim(), String(source).trim(), saved]);
  const removed = await client.query("DELETE FROM working_list_people WHERE gc_phone_key(phone) = $1", [key]);
  // CRM contacts with this mobile are kept but flagged, so nothing is lost.
  await client.query(`
    UPDATE contacts SET do_not_contact = TRUE,
      dnc_reason = COALESCE(NULLIF(dnc_reason, ''), 'On the do-not-contact list'), updated_at = NOW()
    WHERE gc_phone_key(phone) = $1 AND do_not_contact IS NOT TRUE
  `, [key]);
  return { id: entry.rows[0].id, removed: removed.rowCount };
}

module.exports = { phoneKey, blockedKeys, isBlocked, addAndRemove };
