// Deal Maker API (/api/deal-maker, CRM admin key). See DEAL-MAKER notes in CLAUDE.md.
// Stores references and deal information only. Names and phones are read live
// from contacts / working_list_people; properties from the Off-Market files.
// Phone numbers and notes are only ever sent in request bodies, never in URLs,
// and never logged.
const express = require("express");
const { query, pool } = require("../../db");
const { offMarketListings } = require("../../agent");
const L = require("../../dealMaker/logic");

const router = express.Router();

const PEOPLE_SQL = `
  SELECT dp.*, dp.next_action_at::text AS next_action_day,
    CASE dp.contact_source
      WHEN 'contact' THEN NULLIF(TRIM(COALESCE(c.first_name, '') || ' ' || COALESCE(c.last_name, '')), '')
      ELSE w.name END AS name,
    CASE dp.contact_source WHEN 'contact' THEN c.phone ELSE w.phone END AS phone,
    CASE dp.contact_source WHEN 'contact' THEN c.address ELSE w.address END AS contact_address,
    COALESCE(c.do_not_contact, FALSE) AS contact_dnc,
    c.dnc_reason AS contact_dnc_reason,
    w.details AS wl_details,
    EXISTS (SELECT 1 FROM do_not_contact_numbers d
      WHERE d.phone_key = gc_phone_key(CASE dp.contact_source WHEN 'contact' THEN c.phone ELSE w.phone END)) AS list_dnc,
    (c.id IS NULL AND w.id IS NULL) AS contact_missing,
    (SELECT MAX(a.created_at) FROM deal_activity a WHERE a.person_id = dp.id AND a.type <> 'todo_done') AS last_activity_at,
    (SELECT a.note FROM deal_activity a WHERE a.person_id = dp.id AND a.type = 'note' ORDER BY a.created_at DESC, a.id DESC LIMIT 1) AS last_note,
    (SELECT COUNT(*)::int FROM deal_activity a WHERE a.person_id = dp.id AND a.type = 'note') AS note_count
  FROM deal_people dp
  LEFT JOIN contacts c ON dp.contact_source = 'contact' AND c.id::text = dp.contact_ref
  LEFT JOIN working_list_people w ON dp.contact_source = 'working_list' AND w.id::text = dp.contact_ref
`;

// Do-not-contact, from every place it can be recorded.
function dncFor(row) {
  if (row.dnc_status === "do_not_contact") return { blocked: true, reason: "Marked do not contact on Deal Maker" };
  if (row.list_dnc) return { blocked: true, reason: "On the do-not-contact list (said no)" };
  if (row.contact_dnc) return { blocked: true, reason: row.contact_dnc_reason ? `Do Not Contact: ${row.contact_dnc_reason}` : "Marked Do Not Contact in Contacts" };
  if (L.dncFromText(row.wl_details)) return { blocked: true, reason: "Working List says do not contact (DNCR or unsubscribed)" };
  return { blocked: false, reason: "" };
}

function shapePerson(row) {
  const name = row.contact_missing ? "Contact deleted" : (row.name || "No name");
  return {
    id: row.id, role: row.role, source: row.contact_source, ref: row.contact_ref,
    name, first_name: name.split(/\s+/)[0], phone: row.phone || "",
    contact_missing: row.contact_missing,
    dnc: dncFor(row), dnc_status: row.dnc_status,
    budget_min: row.budget_min ? Number(row.budget_min) : null,
    budget_max: row.budget_max ? Number(row.budget_max) : null,
    areas: row.areas || [], beds_min: row.beds_min,
    listing_ref: row.listing_ref, contact_address: row.contact_address || "",
    next_action: row.next_action, next_action_at: row.next_action_day || null,
    last_contact_at: row.last_contact_at, last_activity_at: row.last_activity_at,
    last_note: row.last_note || "", note_count: row.note_count || 0,
    status: row.status, created_at: row.created_at, updated_at: row.updated_at,
  };
}

async function loadProperties() {
  let listings = [];
  try {
    listings = offMarketListings();
  } catch (error) {
    if (error.code !== "ENOENT") console.error("Deal Maker could not read Off-Market:", error.message);
  }
  const meta = await query("SELECT listing_ref, authority FROM deal_listing_meta");
  const authority = new Map(meta.rows.map((r) => [r.listing_ref, r.authority]));
  return listings
    .filter((l) => l && l.id && l.status !== "hidden")
    .map((l) => {
      const price = L.parsePrice(l.priceGuide);
      return {
        id: l.id, address: l.address || "", suburb: l.suburb || "",
        priceGuide: l.priceGuide || "", price,
        priceText: price ? (price.min === price.max ? L.money(price.min) : `${L.money(price.min)} – ${L.money(price.max)}`) : "Check price",
        beds: l.beds || "", baths: l.baths || "", cars: l.cars || "",
        status: l.status || "available", vantage: !!l.vantage,
        photo: (l.photos || [])[0] ? `/adam/api/off-market/photos/${l.photos[0]}` : "",
        clientLink: l.shareToken ? `/adam/property/${l.shareToken}` : "",
        authority: authority.get(l.id) || "not_confirmed",
        // The dock shows what can be offered to a buyer. Vantage listings are
        // exclusive to Vantage agents, so they never go to clients.
        inDock: ["available", "under_offer"].includes(l.status || "available") && !l.vantage,
        updatedAt: l.updatedAt || l.createdAt || "",
      };
    })
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
}

async function activePeople(client = pool) {
  const r = await client.query(`${PEOPLE_SQL} WHERE dp.status = 'active' ORDER BY dp.created_at ASC`);
  return r.rows.map(shapePerson);
}

const toMoney = (v) => {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : (L.parsePrice(v)?.max ?? Number(String(v).replace(/[^\d.]/g, "")));
  return Number.isFinite(n) && n > 0 && n < 1e10 ? Math.round(n) : null;
};
const toBeds = (v) => (v === null || v === undefined || v === "" ? null : L.parseBeds(v));
const toAreas = (v) => (Array.isArray(v) ? v : L.splitAreas(v)).map((s) => String(s).trim().slice(0, 80)).filter(Boolean).slice(0, 30);
const toDate = (v) => (v && /^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? String(v) : null);
const toText = (v, max) => (v === null || v === undefined ? null : String(v).trim().slice(0, max) || null);

// GET /api/deal-maker — the whole page in one call.
router.get("/", async (req, res) => {
  try {
    const [people, matchRows, properties, dismissedRows] = await Promise.all([
      activePeople(),
      query(`SELECT m.* FROM deal_matches m JOIN deal_people p ON p.id = m.buyer_id
             WHERE p.status = 'active' ORDER BY m.created_at ASC`),
      loadProperties(),
      query("SELECT note FROM deal_activity WHERE type = 'todo_done' AND created_at > NOW() - INTERVAL '7 days'"),
    ]);
    const matches = matchRows.rows;
    const todos = L.nextActions({ people, matches, properties, dismissed: new Set(dismissedRows.rows.map((r) => r.note)) });
    res.json({ people, matches, properties, todos, today: L.todayISO() });
  } catch (error) {
    console.error("Deal Maker load failed:", error.message);
    res.status(500).json({ error: "Could not load Deal Maker" });
  }
});

// GET /api/deal-maker/refs — who is on the page, for the "On Deal Maker" buttons.
router.get("/refs", async (req, res) => {
  try {
    const r = await query("SELECT contact_source, contact_ref, role FROM deal_people WHERE status = 'active'");
    res.json({ refs: r.rows });
  } catch (error) {
    res.status(500).json({ error: "Could not load Deal Maker" });
  }
});

// Best-effort pre-fill from a Working List details line such as
// "Wants: Broadbeach Waters · ~$5M · 5 bed · House".
function prefillFromDetails(details) {
  const parts = String(details || "").split("·").map((s) => s.trim());
  const wants = parts.find((p) => /^wants:/i.test(p));
  const price = parts.map((p) => (/\$/.test(p) ? L.parsePrice(p) : null)).find(Boolean);
  const beds = parts.map((p) => (/\bbeds?\b/i.test(p) ? L.parseBeds(p) : null)).find(Boolean);
  return {
    budget_min: price && price.min !== price.max ? price.min : null,
    budget_max: price ? price.max : null,
    areas: wants ? L.splitAreas(wants.replace(/^wants:\s*/i, "").replace(/;/g, ",")).filter((a) => !/all suburbs/i.test(a)) : [],
    beds_min: beds || null,
  };
}

// POST /api/deal-maker/search { q } — Contacts and Working List by name, phone or address.
// POST, so a phone number typed into the search never appears in a URL or log.
router.post("/search", async (req, res) => {
  const q = String(req.body?.q || "").trim().slice(0, 100);
  if (q.length < 2) return res.json({ results: [] });
  const digits = L.normalisePhone(q);
  const like = `%${q.replace(/[%_\\]/g, "\\$&")}%`;
  const phoneLike = digits.length >= 4 ? `%${digits.slice(-9)}%` : null;
  try {
    const [contacts, people, refs] = await Promise.all([
      query(`
        SELECT id, first_name, last_name, phone, address, city, is_buyer, is_seller, price_min, price_max,
               buyer_locations, do_not_contact, dnc_reason
        FROM contacts
        WHERE (first_name || ' ' || COALESCE(last_name, '')) ILIKE $1 OR address ILIKE $1
           OR ($2::text IS NOT NULL AND regexp_replace(COALESCE(phone, ''), '\\D', '', 'g') LIKE $2)
           OR ($2::text IS NOT NULL AND regexp_replace(regexp_replace(COALESCE(phone, ''), '\\D', '', 'g'), '^61', '0') LIKE $2)
        ORDER BY updated_at DESC NULLS LAST LIMIT 20`, [like, phoneLike]),
      query(`
        SELECT id, name, phone, address, suburb, details, list_name
        FROM working_list_people
        WHERE name ILIKE $1 OR address ILIKE $1
           OR ($2::text IS NOT NULL AND regexp_replace(regexp_replace(phone, '\\D', '', 'g'), '^61', '0') LIKE $2)
        ORDER BY updated_at DESC NULLS LAST LIMIT 20`, [like, phoneLike]),
      query("SELECT contact_source, contact_ref, role FROM deal_people WHERE status = 'active'"),
    ]);
    const results = [
      ...contacts.rows.map((c) => contactResult(c, refs.rows)),
      ...people.rows.map((w) => workingListResult(w, refs.rows)),
    ];
    res.json({ results });
  } catch (error) {
    console.error("Deal Maker search failed:", error.message);
    res.status(500).json({ error: "Search failed" });
  }
});

const onPage = (refs, source, ref) => refs.filter((r) => r.contact_source === source && r.contact_ref === String(ref)).map((r) => r.role);
function contactResult(c, refs) {
  return {
        source: "contact", ref: String(c.id), name: `${c.first_name || ""} ${c.last_name || ""}`.trim() || "No name",
        phone: c.phone || "", detail: [c.address, c.city].filter(Boolean).join(", "), where: "Contacts",
        is_buyer: !!c.is_buyer, is_seller: !!c.is_seller,
        dnc: c.do_not_contact ? { blocked: true, reason: c.dnc_reason || "Do Not Contact" } : { blocked: false, reason: "" },
        prefill: { budget_min: c.price_min ? Number(c.price_min) : null, budget_max: c.price_max ? Number(c.price_max) : null,
          areas: L.splitAreas(c.buyer_locations), beds_min: null },
        address: c.address || "",
        on_deal_maker: onPage(refs, "contact", c.id),
  };
}
function workingListResult(w, refs) {
  return {
        source: "working_list", ref: String(w.id), name: w.name, phone: w.phone || "",
        detail: [w.address, w.list_name].filter(Boolean).join(" · "), where: "Working List",
        is_buyer: false, is_seller: false,
        dnc: L.dncFromText(w.details) ? { blocked: true, reason: "Working List says do not contact" } : { blocked: false, reason: "" },
        prefill: prefillFromDetails(w.details), address: w.address || "",
        on_deal_maker: onPage(refs, "working_list", w.id),
  };
}

// POST /api/deal-maker/lookup { source, ref } — one person, for the "Add to Deal Maker" buttons.
router.post("/lookup", async (req, res) => {
  const { source } = req.body || {};
  const ref = String(req.body?.ref || "");
  if (!/^\d{1,12}$/.test(ref)) return res.status(400).json({ error: "Choose a person" });
  try {
    const refs = (await query("SELECT contact_source, contact_ref, role FROM deal_people WHERE status = 'active'")).rows;
    if (source === "contact") {
      const r = await query(`SELECT id, first_name, last_name, phone, address, city, is_buyer, is_seller, price_min, price_max,
        buyer_locations, do_not_contact, dnc_reason FROM contacts WHERE id = $1`, [ref]);
      if (r.rowCount) return res.json({ person: contactResult(r.rows[0], refs) });
    } else if (source === "working_list") {
      const r = await query("SELECT id, name, phone, address, suburb, details, list_name FROM working_list_people WHERE id = $1", [ref]);
      if (r.rowCount) return res.json({ person: workingListResult(r.rows[0], refs) });
    }
    res.status(404).json({ error: "That contact no longer exists" });
  } catch (error) {
    console.error("Deal Maker lookup failed:", error.message);
    res.status(500).json({ error: "Could not load this person" });
  }
});

// The live contact behind a reference, or null.
async function findContact(client, source, ref) {
  if (!/^\d{1,12}$/.test(String(ref))) return null;
  const r = source === "contact"
    ? await client.query("SELECT id, TRIM(COALESCE(first_name,'') || ' ' || COALESCE(last_name,'')) AS name, phone FROM contacts WHERE id = $1", [ref])
    : source === "working_list"
      ? await client.query("SELECT id, name, phone FROM working_list_people WHERE id = $1", [ref])
      : { rows: [] };
  return r.rows[0] || null;
}

// POST /api/deal-maker/people — add someone by hand, as buyer, seller or both.
router.post("/people", async (req, res) => {
  const b = req.body || {};
  const source = b.source;
  const ref = String(b.ref || "");
  const roles = [...new Set(Array.isArray(b.roles) ? b.roles : [b.role])].filter((r) => ["buyer", "seller"].includes(r));
  if (!["contact", "working_list"].includes(source) || !ref) return res.status(400).json({ error: "Choose a person to add" });
  if (!roles.length) return res.status(400).json({ error: "Choose buyer, seller or both" });

  const client = await pool.connect();
  try {
    const contact = await findContact(client, source, ref);
    if (!contact) return res.status(404).json({ error: "That contact no longer exists" });

    // Same phone as someone else already on the page: ask, never merge.
    if (!b.force) {
      const phone = L.normalisePhone(contact.phone);
      if (phone.length >= 8) {
        const others = (await activePeople(client)).filter((p) => !(p.source === source && p.ref === ref) && L.normalisePhone(p.phone) === phone);
        if (others.length) {
          return res.status(409).json({
            error: `${others[0].name} is already on Deal Maker with the same phone number.`,
            conflict: { id: others[0].id, name: others[0].name, role: others[0].role },
          });
        }
      }
    }

    await client.query("BEGIN");
    const added = [];
    const already = [];
    for (const role of roles) {
      const r = await client.query(`
        INSERT INTO deal_people (contact_source, contact_ref, role, budget_min, budget_max, areas, beds_min, listing_ref, next_action, next_action_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
        ON CONFLICT (contact_source, contact_ref, role) WHERE status = 'active' DO NOTHING
        RETURNING id`,
      [source, ref, role,
        role === "buyer" ? toMoney(b.budget_min) : null, role === "buyer" ? toMoney(b.budget_max) : null,
        role === "buyer" ? toAreas(b.areas || []) : [], role === "buyer" ? toBeds(b.beds_min) : null,
        role === "seller" ? toText(b.listing_ref, 200) : null,
        toText(b.next_action, 300), toDate(b.next_action_at)]);
      if (r.rowCount) {
        added.push(role);
        await client.query("INSERT INTO deal_activity (person_id, type, note) VALUES ($1, 'added', $2)", [r.rows[0].id, `Added as ${role}`]);
      } else already.push(role);
    }
    await client.query("COMMIT");
    if (!added.length) return res.status(409).json({ error: `Already on Deal Maker as ${already.join(" and ")}` });
    res.status(201).json({ added, already });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Deal Maker add failed:", error.message);
    res.status(500).json({ error: "Could not add this person" });
  } finally {
    client.release();
  }
});

// PATCH /api/deal-maker/people/:id — edit wants, next action, property, DNC, or remove.
router.patch("/people/:id", async (req, res) => {
  const id = Number(req.params.id);
  const b = req.body || {};
  const sets = [];
  const vals = [];
  const set = (col, v) => { vals.push(v); sets.push(`${col} = $${vals.length}`); };
  if ("budget_min" in b) set("budget_min", toMoney(b.budget_min));
  if ("budget_max" in b) set("budget_max", toMoney(b.budget_max));
  if ("areas" in b) set("areas", toAreas(b.areas || []));
  if ("beds_min" in b) set("beds_min", toBeds(b.beds_min));
  if ("listing_ref" in b) set("listing_ref", toText(b.listing_ref, 200));
  if ("next_action" in b) set("next_action", toText(b.next_action, 300));
  if ("next_action_at" in b) set("next_action_at", toDate(b.next_action_at));
  if ("dnc_status" in b) {
    if (!["unknown", "clear", "do_not_contact"].includes(b.dnc_status)) return res.status(400).json({ error: "Unknown do-not-contact status" });
    set("dnc_status", b.dnc_status);
  }
  let note = "";
  if (b.status === "removed") {
    if (!L.REMOVE_REASONS.includes(b.removed_reason)) return res.status(400).json({ error: "Say why they're being removed" });
    set("status", "removed");
    set("removed_reason", b.removed_reason);
    note = `Removed: ${b.removed_reason.replace("_", " ")}`;
  }
  if (!sets.length) return res.status(400).json({ error: "Nothing to change" });
  try {
    vals.push(id);
    const r = await query(`UPDATE deal_people SET ${sets.join(", ")}, updated_at = NOW() WHERE id = $${vals.length} AND status = 'active' RETURNING id`, vals);
    if (!r.rowCount) return res.status(404).json({ error: "This person is no longer on Deal Maker" });
    await query("INSERT INTO deal_activity (person_id, type, note) VALUES ($1, $2, $3)",
      [id, note ? "removed" : "edited", note || `Updated ${Object.keys(b).join(", ")}`]);
    res.json({ ok: true });
  } catch (error) {
    console.error("Deal Maker update failed:", error.message);
    res.status(500).json({ error: "Could not save" });
  }
});

// POST /api/deal-maker/matches { buyer_id, listing_ref } — link a property to a buyer.
router.post("/matches", async (req, res) => {
  const buyerId = Number(req.body?.buyer_id);
  const listingRef = toText(req.body?.listing_ref, 200);
  try {
    const buyer = await query("SELECT id FROM deal_people WHERE id = $1 AND role = 'buyer' AND status = 'active'", [buyerId]);
    if (!buyer.rowCount) return res.status(404).json({ error: "That buyer is no longer on Deal Maker" });
    const property = (await loadProperties()).find((p) => p.id === listingRef);
    if (!property) return res.status(404).json({ error: "That property is no longer available" });
    const r = await query(`
      INSERT INTO deal_matches (buyer_id, listing_ref) VALUES ($1, $2)
      ON CONFLICT (buyer_id, listing_ref) DO NOTHING RETURNING *`, [buyerId, listingRef]);
    if (!r.rowCount) return res.status(409).json({ error: "Already linked" });
    await query("INSERT INTO deal_activity (person_id, match_id, type, note) VALUES ($1, $2, 'linked', $3)",
      [buyerId, r.rows[0].id, `Linked ${property.address}`]);
    res.status(201).json({ match: r.rows[0] });
  } catch (error) {
    console.error("Deal Maker link failed:", error.message);
    res.status(500).json({ error: "Could not link this property" });
  }
});

// PATCH /api/deal-maker/matches/:id { step, passed_reason, confirmed_sent }
router.patch("/matches/:id", async (req, res) => {
  const id = Number(req.params.id);
  const { step, passed_reason: reason, confirmed_sent: confirmedSent } = req.body || {};
  if (!L.STEPS.includes(step)) return res.status(400).json({ error: "Unknown step" });
  if (step === "passed" && !L.PASSED_REASONS.includes(reason)) return res.status(400).json({ error: "Say why they passed" });
  try {
    const cur = await query(`SELECT m.*, p.status AS person_status FROM deal_matches m JOIN deal_people p ON p.id = m.buyer_id WHERE m.id = $1`, [id]);
    const m = cur.rows[0];
    if (!m || m.person_status !== "active") return res.status(404).json({ error: "This link is no longer on Deal Maker" });
    // A property only becomes "Sent" once Adam confirms he sent the text.
    if (step === "sent" && m.step === "linked" && confirmedSent !== true) {
      return res.status(400).json({ error: "Use Text, then confirm you sent it" });
    }
    const r = await query(`
      UPDATE deal_matches SET step = $1::varchar, passed_reason = $2::varchar,
        sent_at = CASE WHEN $1::varchar = 'sent' AND sent_at IS NULL THEN NOW() ELSE sent_at END,
        updated_at = NOW()
      WHERE id = $3 RETURNING *`, [step, step === "passed" ? reason : null, id]);
    await query("INSERT INTO deal_activity (person_id, match_id, type, note) VALUES ($1, $2, 'step', $3)",
      [m.buyer_id, id, step === "passed" ? `Passed (${reason})` : `Step: ${step}`]);
    res.json({ match: r.rows[0] });
  } catch (error) {
    console.error("Deal Maker step failed:", error.message);
    res.status(500).json({ error: "Could not change the step" });
  }
});

// POST /api/deal-maker/activity { person_id, match_id?, type, note }
// type: call, text (Adam confirmed he sent it), note, kept (14-day check), todo_done.
router.post("/activity", async (req, res) => {
  const b = req.body || {};
  const personId = Number(b.person_id) || null;
  const type = String(b.type || "");
  if (!["call", "text", "note", "kept", "todo_done"].includes(type)) return res.status(400).json({ error: "Unknown activity" });
  const note = String(b.note || "").trim().slice(0, 2000);
  if (type === "note" && !note) return res.status(400).json({ error: "Write a note first" });
  if (type === "todo_done" && !note) return res.status(400).json({ error: "Missing item" });
  try {
    if (personId) {
      const p = await query("SELECT id FROM deal_people WHERE id = $1 AND status = 'active'", [personId]);
      if (!p.rowCount) return res.status(404).json({ error: "This person is no longer on Deal Maker" });
    } else if (type !== "todo_done") {
      return res.status(400).json({ error: "Choose a person" });
    }
    let matchId = Number(b.match_id) || null;
    if (matchId) {
      const m = await query("SELECT id FROM deal_matches WHERE id = $1 AND buyer_id = $2", [matchId, personId]);
      if (!m.rowCount) matchId = null;
    }
    const r = await query("INSERT INTO deal_activity (person_id, match_id, type, note) VALUES ($1, $2, $3, $4) RETURNING *",
      [personId, matchId, type, note]);
    if (personId && ["call", "text"].includes(type)) {
      await query("UPDATE deal_people SET last_contact_at = NOW(), updated_at = NOW() WHERE id = $1", [personId]);
    }
    let match = null;
    if (type === "text" && matchId) {
      const u = await query(`UPDATE deal_matches SET step = 'sent', sent_at = COALESCE(sent_at, NOW()), updated_at = NOW()
        WHERE id = $1 AND step = 'linked' RETURNING *`, [matchId]);
      match = u.rows[0] || null;
    }
    res.status(201).json({ activity: r.rows[0], match });
  } catch (error) {
    console.error("Deal Maker activity failed:", error.message);
    res.status(500).json({ error: "Could not save" });
  }
});

// GET /api/deal-maker/people/:id/activity — history, newest first.
router.get("/people/:id/activity", async (req, res) => {
  try {
    const r = await query(`
      SELECT a.id, a.type, a.note, a.created_at, a.match_id
      FROM deal_activity a WHERE a.person_id = $1 AND a.type <> 'todo_done'
      ORDER BY a.created_at DESC LIMIT 100`, [Number(req.params.id)]);
    res.json({ activity: r.rows });
  } catch (error) {
    res.status(500).json({ error: "Could not load history" });
  }
});

// PUT /api/deal-maker/listings/authority { listing_ref, authority }
router.put("/listings/authority", async (req, res) => {
  const ref = toText(req.body?.listing_ref, 200);
  const authority = req.body?.authority;
  if (!ref || !L.AUTHORITY.includes(authority)) return res.status(400).json({ error: "Choose an authority status" });
  try {
    await query(`INSERT INTO deal_listing_meta (listing_ref, authority) VALUES ($1, $2)
      ON CONFLICT (listing_ref) DO UPDATE SET authority = EXCLUDED.authority, updated_at = NOW()`, [ref, authority]);
    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ error: "Could not save" });
  }
});

module.exports = router;
module.exports.prefillFromDetails = prefillFromDetails;
