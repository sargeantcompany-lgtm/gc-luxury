const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const checklists = require("../listingChecklists");
const db = require("../db");
const { sendFormEmail } = require("../notify");

// Adam Sargeant appraisal / offer / off-market site, served under /adam by
// server/index.js (ported from the standalone appraisal-proposal-tool app).
// Records are JSON files under DATA_DIR - on Railway that must point at a
// mounted volume, or everything is lost on redeploy.
const PUBLIC_DIR = path.join(__dirname, "..", "..", "agent", "public");
const DATA_DIR = process.env.AGENT_DATA_DIR || path.join(__dirname, "..", "..", "agent", "data");
const APPRAISALS_DIR = path.join(DATA_DIR, "appraisals");
const MAX_BODY_BYTES = 1024 * 1024; // 1MB — appraisal JSON has no embedded images, so this is generous
const ADMIN_PASSWORD = process.env.AGENT_ADMIN_PASSWORD || "";
const ADMIN_COOKIE = "admin_session";
const ADMIN_COOKIE_MAX_AGE = 60 * 60 * 24 * 30; // 30 days

const OFFER_LINKS_DIR = path.join(DATA_DIR, "offer-links");
const OFFERS_DIR = path.join(DATA_DIR, "offers");

const OM_LISTINGS_DIR = path.join(DATA_DIR, "off-market-listings");
const OM_ACCESS_DIR = path.join(DATA_DIR, "off-market-access");
const OM_PHOTOS_DIR = path.join(DATA_DIR, "off-market-photos");
const VANTAGE_SHARES_DIR = path.join(DATA_DIR, "vantage-shares");
const MAX_PHOTO_BYTES = 8 * 1024 * 1024; // admin page resizes before upload, so real photos land well under this

fs.mkdirSync(APPRAISALS_DIR, { recursive: true });
fs.mkdirSync(OFFER_LINKS_DIR, { recursive: true });
fs.mkdirSync(OFFERS_DIR, { recursive: true });
fs.mkdirSync(OM_LISTINGS_DIR, { recursive: true });
fs.mkdirSync(OM_ACCESS_DIR, { recursive: true });
fs.mkdirSync(OM_PHOTOS_DIR, { recursive: true });
fs.mkdirSync(VANTAGE_SHARES_DIR, { recursive: true });

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

function send(res, status, body, contentType) {
  res.writeHead(status, { "Content-Type": contentType || "text/plain; charset=utf-8" });
  res.end(body);
}

function sendJSON(res, status, obj) {
  send(res, status, JSON.stringify(obj), "application/json; charset=utf-8");
}

// Admin session: the cookie holds an HMAC derived from ADMIN_PASSWORD, so no
// server-side session store is needed, and changing the password logs
// everyone out.
function adminToken() {
  return crypto.createHmac("sha256", ADMIN_PASSWORD).update("admin-session-v1").digest("hex");
}

function parseCookies(req) {
  const out = {};
  (req.headers.cookie || "").split(";").forEach((part) => {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  });
  return out;
}

function safeEqual(a, b) {
  const ab = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

function isAdmin(req) {
  if (!ADMIN_PASSWORD) return false;
  const token = parseCookies(req)[ADMIN_COOKIE];
  return !!token && safeEqual(token, adminToken());
}

function setAdminCookie(req, res, value, maxAge) {
  const secure = req.headers["x-forwarded-proto"] === "https" ? "; Secure" : "";
  res.setHeader(
    "Set-Cookie",
    `${ADMIN_COOKIE}=${encodeURIComponent(value)}; Path=/adam; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`
  );
}

async function handleAdminLogin(req, res) {
  if (!ADMIN_PASSWORD) return sendJSON(res, 503, { error: "ADMIN_PASSWORD is not set on the server" });
  let password = "";
  try {
    password = (JSON.parse(await readBody(req)) || {}).password || "";
  } catch (e) {
    return sendJSON(res, 400, { error: "Invalid request" });
  }
  if (!safeEqual(password, ADMIN_PASSWORD)) return sendJSON(res, 401, { error: "Wrong password" });
  setAdminCookie(req, res, adminToken(), ADMIN_COOKIE_MAX_AGE);
  sendJSON(res, 200, { ok: true });
}

function readRaw(req, maxBytes) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error("Body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function readBody(req) {
  return (await readRaw(req, MAX_BODY_BYTES)).toString("utf8");
}

function slugify(str) {
  return (str || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

function randomSuffix() {
  return crypto.randomBytes(3).toString("hex");
}

function appraisalPath(id) {
  return path.join(APPRAISALS_DIR, `${id}.json`);
}

async function handleSaveAppraisal(req, res) {
  let body;
  try {
    body = await readBody(req);
  } catch (e) {
    return sendJSON(res, 413, { error: "Request too large" });
  }
  let data;
  try {
    data = JSON.parse(body);
  } catch (e) {
    return sendJSON(res, 400, { error: "Invalid JSON" });
  }

  const address = (data && data.client && data.client.address) || "appraisal";
  const slug = slugify(address) || "appraisal";
  const id = `${slug}-${randomSuffix()}`;

  const client = (data && data.client) || {};
  const byAdmin = isAdmin(req);
  const record = {
    id,
    createdAt: new Date().toISOString(),
    address: client.address || "",
    clientName: client.name || "",
    // Only appraisals Adam made show up in a client's portal by mobile.
    byAdmin,
    data,
  };

  fs.writeFile(appraisalPath(id), JSON.stringify(record), (err) => {
    if (err) return sendJSON(res, 500, { error: "Could not save appraisal" });
    // Saving an appraisal with the owner's mobile registers them as a client,
    // so they can log in with their first name and that mobile.
    const mobile = normMobile(client.mobile);
    if (byAdmin && mobile && client.name && !findClientByMobile(mobile)) newClient(str(client.name, 120), mobile, { source: "appraisal" });
    sendJSON(res, 200, { id });
  });
}

function handleGetAppraisal(req, res, id) {
  fs.readFile(appraisalPath(id), "utf8", (err, contents) => {
    if (err) return sendJSON(res, 404, { error: "Not found" });
    let record;
    try {
      record = JSON.parse(contents);
    } catch (e) {
      return sendJSON(res, 500, { error: "Corrupt record" });
    }
    // The sign-up lives on the record, so the client's link shows they've done it.
    sendJSON(res, 200, record.summerSignup ? { ...record.data, summerSignup: record.summerSignup } : record.data);
  });
}

// End of 20 December, Gold Coast time. Same date in appraisal-tool.html.
const SUMMER_SIGNUP_CLOSES = Date.parse("2026-12-20T23:59:59+10:00");
const SITE_URL = "https://gcluxury.com.au";

// Adds the sign-up to the CRM, on the existing contact if the mobile is known.
async function saveSummerSignupToCrm(record) {
  const { name, mobile } = record.summerSignup;
  const brand = await db.query("SELECT id FROM brands WHERE name = $1", ["GC Luxury"]);
  const brandId = brand.rows[0]?.id || null;
  const digits = mobile.replace(/\D/g, "");
  const existing = await db.query(
    "SELECT id FROM contacts WHERE brand_id = $1 AND regexp_replace(phone, '\\D', '', 'g') = $2 LIMIT 1",
    [brandId, digits]
  );
  let contactId = existing.rows[0]?.id;
  if (!contactId) {
    const [firstName, ...rest] = name.split(/\s+/);
    const created = await db.query(
      `INSERT INTO contacts (brand_id, first_name, last_name, phone, address, source, pipeline_stage)
       VALUES ($1, $2, $3, $4, $5, 'Summer Auction Appraisal', 'New')
       RETURNING id`,
      [brandId, firstName, rest.join(" "), mobile, record.address]
    );
    contactId = created.rows[0].id;
  }
  await db.query(
    "INSERT INTO contact_notes (contact_id, note, created_by) VALUES ($1, $2, $3)",
    [contactId, `Signed up for the Summer Auction: ${record.address}\n${SITE_URL}/adam/a/${record.id}`, "Summer Auction Appraisal"]
  );
  await db.query(
    `INSERT INTO activity_log (contact_id, brand_id, type, description)
     VALUES ($1, $2, 'summer_auction_signup', $3)`,
    [contactId, brandId, `Summer Auction sign-up from ${name}: ${record.address}`]
  );
}

function emailSummerSignup(record) {
  const { name, mobile } = record.summerSignup;
  return sendFormEmail({
    subject: `Summer Auction sign-up: ${record.address || name}`,
    title: "New Summer Auction sign-up",
    subtitle: record.address,
    rows: [
      ["Name", name],
      ["Mobile", mobile],
      ["Property", record.address],
      ["Appraisal", `${SITE_URL}/adam/a/${record.id}`],
    ],
  });
}

// The sign-up is already saved by now, so a failure here is logged and doesn't
// reach the client. It still shows on the Appraisals Sent tab in /admin.
function announceSummerSignup(record) {
  emailSummerSignup(record);
  saveSummerSignupToCrm(record).catch((e) => console.error(`Summer Auction sign-up ${record.id}: CRM save failed:`, e));
}

// The "Sign up for the Summer Auction" button on a client's appraisal link.
// Public like the link itself; the unguessable id is the access control.
async function handleSummerSignup(req, res, id) {
  let body;
  try {
    body = JSON.parse(await readBody(req));
  } catch (e) {
    return sendJSON(res, 400, { error: "Invalid request" });
  }
  const name = str(body && body.name, 120);
  const mobile = str(body && body.mobile, 30);
  if (!name || !/[0-9]/.test(mobile)) return sendJSON(res, 400, { error: "Name and mobile are required" });

  let record;
  try {
    record = JSON.parse(fs.readFileSync(appraisalPath(id), "utf8"));
  } catch (e) {
    return sendJSON(res, 404, { error: "Not found" });
  }
  if (!record.data || !record.data.summerAuction) return sendJSON(res, 400, { error: "Not a Summer Auction appraisal" });
  // Already signed up: nothing to change, and no second alert.
  if (record.summerSignup) return sendJSON(res, 200, { ok: true });
  if (Date.now() > SUMMER_SIGNUP_CLOSES) return sendJSON(res, 403, { error: "Summer Auction sign-ups have closed" });

  record.summerSignup = { name, mobile, at: new Date().toISOString() };
  fs.writeFile(appraisalPath(id), JSON.stringify(record), (err) => {
    if (err) return sendJSON(res, 500, { error: "Could not save sign-up" });
    sendJSON(res, 200, { ok: true });
    announceSummerSignup(record);
  });
}

function handleListAppraisals(req, res) {
  fs.readdir(APPRAISALS_DIR, (err, files) => {
    if (err) return sendJSON(res, 500, { error: "Could not list appraisals" });
    const jsonFiles = files.filter((f) => f.endsWith(".json"));
    const records = jsonFiles.map((f) => {
      try {
        const record = JSON.parse(fs.readFileSync(path.join(APPRAISALS_DIR, f), "utf8"));
        const mobile = record.data && record.data.client && record.data.client.mobile;
        return { id: record.id, createdAt: record.createdAt, address: record.address, clientName: record.clientName, mobile: normMobile(mobile), summerSignup: record.summerSignup || null };
      } catch (e) {
        return null;
      }
    }).filter(Boolean);
    records.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    sendJSON(res, 200, records);
  });
}

/* ---------------- Offers ----------------
 * Online version of the Ray White "Letter of Offer". Adam creates an offer
 * link per property in /admin (/offer/:linkId); buyers submit offers through
 * it and each one is stored as a JSON file under DATA_DIR/offers.
 */

function readJSONDir(dir) {
  return fs.readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => {
      try {
        return JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
      } catch (e) {
        return null;
      }
    })
    .filter(Boolean)
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

function readOfferLink(id) {
  if (!/^[a-z0-9-]+$/i.test(id)) return null;
  try {
    return JSON.parse(fs.readFileSync(path.join(OFFER_LINKS_DIR, `${id}.json`), "utf8"));
  } catch (e) {
    return null;
  }
}

function str(v, max) {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

// Parses a dollar amount like "$1,250,000". Returns null when blank and NaN
// when it isn't a number (e.g. "1.2m"), so callers can tell the two apart.
function money(v) {
  const s = String(v == null ? "" : v).replace(/[$,\s]/g, "");
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 ? n : NaN;
}

async function readJSONBody(req, res) {
  try {
    return JSON.parse(await readBody(req)) || {};
  } catch (e) {
    sendJSON(res, 400, { error: "Invalid request" });
    return null;
  }
}

async function handleCreateOfferLink(req, res) {
  const body = await readJSONBody(req, res);
  if (!body) return;
  const address = str(body.address, 200);
  if (!address) return sendJSON(res, 400, { error: "Property address is required" });
  const id = `${slugify(address) || "property"}-${randomSuffix()}`;
  const record = { id, createdAt: new Date().toISOString(), address, agent: str(body.agent, 120) || "Adam Sargeant" };
  fs.writeFileSync(path.join(OFFER_LINKS_DIR, `${id}.json`), JSON.stringify(record));
  sendJSON(res, 200, record);
}

function validateOffer(body) {
  const errors = {};
  const offer = {
    buyerNames: str(body.buyerNames, 500),
    email: str(body.email, 200),
    mobile: str(body.mobile, 40),
    solicitor: str(body.solicitor, 500),
    purchasePrice: money(body.purchasePrice),
    initialDeposit: money(body.initialDeposit),
    balanceDeposit: money(body.balanceDeposit),
    balanceDepositPayableOn: str(body.balanceDepositPayableOn, 200),
    finance: body.finance === "yes" || body.finance === "no" ? body.finance : "",
    financeDays: str(body.financeDays, 10),
    pestBuilding: body.pestBuilding === "yes" || body.pestBuilding === "no" ? body.pestBuilding : "",
    pestBuildingDays: str(body.pestBuildingDays, 10),
    settlement: ["30", "45", "other"].includes(body.settlement) ? body.settlement : "",
    settlementOther: str(body.settlementOther, 200),
    otherTerms: str(body.otherTerms, 3000),
    signature: str(body.signature, 200),
    agreed: body.agreed === true,
  };

  if (!offer.buyerNames) errors.buyerNames = "Enter the buyer's full name(s)";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(offer.email)) errors.email = "Enter a valid email";
  if (offer.mobile.replace(/[^\d]/g, "").length < 8) errors.mobile = "Enter a valid mobile number";
  if (!offer.purchasePrice) errors.purchasePrice = "Enter your offer price";
  if (Number.isNaN(offer.initialDeposit)) errors.initialDeposit = "Enter an amount in dollars";
  if (Number.isNaN(offer.balanceDeposit)) errors.balanceDeposit = "Enter an amount in dollars";
  if (!offer.finance) errors.finance = "Choose yes or no";
  if (offer.finance === "yes" && !/^\d{1,3}$/.test(offer.financeDays)) errors.financeDays = "Number of days";
  if (!offer.pestBuilding) errors.pestBuilding = "Choose yes or no";
  if (offer.pestBuilding === "yes" && !/^\d{1,3}$/.test(offer.pestBuildingDays)) errors.pestBuildingDays = "Number of days";
  if (!offer.settlement) errors.settlement = "Choose a settlement period";
  if (offer.settlement === "other" && !offer.settlementOther) errors.settlementOther = "Enter the settlement you'd like";
  if (!offer.signature) errors.signature = "Type your full name to sign";
  if (!offer.agreed) errors.agreed = "Please confirm to submit your offer";

  if (offer.finance !== "yes") offer.financeDays = "";
  if (offer.pestBuilding !== "yes") offer.pestBuildingDays = "";
  if (offer.settlement !== "other") offer.settlementOther = "";
  return { offer, errors };
}

function fmtMoney(n) {
  return n || n === 0 ? "$" + Number(n).toLocaleString("en-AU") : "—";
}

function yesNoDays(yn, days) {
  return yn === "yes" ? `Yes — ${days} days` : yn === "no" ? "No" : "—";
}

function notifyOffer(o) {
  const rows = [
    ["Property", o.address],
    ["Buyer/s full names", o.buyerNames],
    ["Email", o.email],
    ["Mobile", o.mobile],
    ["Buyer's solicitor", o.solicitor || "—"],
    ["Purchase price", fmtMoney(o.purchasePrice)],
    ["Initial deposit", fmtMoney(o.initialDeposit) + " — payable when buyer signs a Contract of Sale"],
    ["Balance deposit", fmtMoney(o.balanceDeposit) + (o.balanceDepositPayableOn ? " — payable on " + o.balanceDepositPayableOn : "")],
    ["Subject to finance", yesNoDays(o.finance, o.financeDays)],
    ["Subject to pest & building", yesNoDays(o.pestBuilding, o.pestBuildingDays)],
    ["Settlement", o.settlement === "other" ? o.settlementOther : o.settlement + " days"],
    ["Other terms & conditions", o.otherTerms || "—"],
    ["Agent", o.agent],
    ["Signed (typed name)", o.signature],
    ["Submitted", new Date(o.createdAt).toLocaleString("en-AU", { timeZone: "Australia/Brisbane", dateStyle: "full", timeStyle: "short" })],
  ];
  return sendFormEmail({
    subject: `New offer ${fmtMoney(o.purchasePrice)} — ${o.address}`,
    title: `New offer: ${fmtMoney(o.purchasePrice)}`,
    subtitle: o.address,
    rows,
    replyTo: o.email,
  });
}

async function handleSubmitOffer(req, res) {
  const body = await readJSONBody(req, res);
  if (!body) return;
  // Two kinds of offer link: a per-property one (/offer/:linkId, address fixed
  // by the agent) and the general one (/offer, buyer types the address).
  const linkId = str(body.linkId, 100);
  const link = linkId
    ? readOfferLink(linkId)
    : { id: null, address: str(body.address, 200), agent: "Adam Sargeant" };
  if (!link) return sendJSON(res, 404, { error: "This offer link is no longer valid" });

  const { offer, errors } = validateOffer(body);
  if (!link.address) errors.address = "Enter the property address";
  if (Object.keys(errors).length) return sendJSON(res, 400, { error: "Please check the highlighted fields", fields: errors });

  const id = `${Date.now().toString(36)}-${randomSuffix()}`;
  const record = {
    id,
    createdAt: new Date().toISOString(),
    linkId: link.id,
    clientId: (currentClient(req) || {}).id || null, // shows in that client's portal
    address: link.address,
    agent: link.agent,
    ...offer,
  };
  fs.writeFile(path.join(OFFERS_DIR, `${id}.json`), JSON.stringify(record), (err) => {
    if (err) return sendJSON(res, 500, { error: "Could not save your offer — please call the agent" });
    sendJSON(res, 200, { ok: true });
    notifyOffer(record);
  });
}

/* ---------------- Off-market ----------------
 * Private listings Adam shares with selected buyers. He manages listings and
 * photos in /admin, and creates one access record per person; each record's
 * id is the secret in their link (/off-market/:id). Revoking = deleting the
 * record. Photos are only served to an admin or a valid access link.
 */

const OM_STATUSES = ["available", "under_offer", "sold", "hidden"];

function readRecord(dir, id) {
  if (!/^[a-z0-9-]+$/i.test(id)) return null;
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, `${id}.json`), "utf8"));
  } catch (e) {
    return null;
  }
}

function writeRecord(dir, record) {
  fs.writeFileSync(path.join(dir, `${record.id}.json`), JSON.stringify(record));
}

function isPhotoName(name) {
  return /^[a-f0-9]{24}\.jpg$/.test(name);
}

function deletePhotos(names) {
  names.filter(isPhotoName).forEach((n) => fs.unlink(path.join(OM_PHOTOS_DIR, n), () => {}));
}

function cleanListing(body) {
  return {
    address: str(body.address, 200),
    suburb: str(body.suburb, 100),
    priceGuide: str(body.priceGuide, 100),
    beds: str(body.beds, 5),
    baths: str(body.baths, 5),
    cars: str(body.cars, 5),
    land: str(body.land, 50),
    floor: str(body.floor, 50),
    headline: str(body.headline, 200),
    description: str(body.description, 8000),
    highlights: str(body.highlights, 8000), // one per line
    location: str(body.location, 3000),     // one per line
    videoUrl: /^https?:\/\//i.test(str(body.videoUrl, 500)) ? str(body.videoUrl, 500) : "",
    status: OM_STATUSES.includes(body.status) ? body.status : "available",
    // Vantage listings are exclusive to Vantage agents (/vantage) - never on
    // the client portal or the off-market access links.
    vantage: body.vantage === true,
    photos: Array.isArray(body.photos) ? body.photos.filter(isPhotoName).slice(0, 40) : [],
  };
}

async function handleSaveListing(req, res, id) {
  const body = await readJSONBody(req, res);
  if (!body) return;
  const fields = cleanListing(body);
  if (!fields.address) return sendJSON(res, 400, { error: "Property address is required" });

  const now = new Date().toISOString();
  let record;
  if (id) {
    const existing = readRecord(OM_LISTINGS_DIR, id);
    if (!existing) return sendJSON(res, 404, { error: "Listing not found" });
    deletePhotos(existing.photos.filter((p) => !fields.photos.includes(p)));
    record = { ...existing, ...fields, updatedAt: now };
  } else {
    record = { id: `${slugify(fields.address) || "property"}-${randomSuffix()}`, createdAt: now, updatedAt: now, ...fields };
  }
  ensureShareToken(record);
  writeRecord(OM_LISTINGS_DIR, record);
  sendJSON(res, 200, record);
}

/* Client links: every listing has its own link (/property/:shareToken) that
 * Adam can send to any client - one property, no login. The token is the
 * secret, so "New link" (a fresh token) switches the old link off.
 */
function newShareToken(listing) {
  return `${slugify(listing.address) || "property"}-${crypto.randomBytes(8).toString("hex")}`;
}

// Listings saved before client links existed get their token on first use.
function ensureShareToken(listing) {
  if (listing.shareToken) return false;
  listing.shareToken = newShareToken(listing);
  listing.shareViews = 0;
  listing.shareLastViewedAt = null;
  return true;
}

function adminListings() {
  return readJSONDir(OM_LISTINGS_DIR).map((l) => {
    if (ensureShareToken(l)) writeRecord(OM_LISTINGS_DIR, l);
    return l;
  });
}

function findByShareToken(token) {
  if (!/^[a-z0-9-]+$/i.test(token || "")) return null;
  return readJSONDir(OM_LISTINGS_DIR).find((l) => l.shareToken && safeEqual(l.shareToken, token)) || null;
}

function handleNewShareLink(res, id) {
  const listing = readRecord(OM_LISTINGS_DIR, id);
  if (!listing) return sendJSON(res, 404, { error: "Listing not found" });
  listing.shareToken = newShareToken(listing);
  listing.shareViews = 0;
  listing.shareLastViewedAt = null;
  writeRecord(OM_LISTINGS_DIR, listing);
  sendJSON(res, 200, listing);
}

function handleViewProperty(res, token) {
  const listing = findByShareToken(token);
  if (!listing || listing.status === "hidden") return sendJSON(res, 404, { error: "This link is no longer active" });
  listing.shareViews = (listing.shareViews || 0) + 1;
  listing.shareLastViewedAt = new Date().toISOString();
  writeRecord(OM_LISTINGS_DIR, listing);
  const { id, address, suburb, priceGuide, beds, baths, cars, land, floor, headline, description, highlights, location, videoUrl, status, photos } = listing;
  sendJSON(res, 200, { listing: { id, address, suburb, priceGuide, beds, baths, cars, land, floor, headline, description, highlights, location, videoUrl, status, photos } });
}

function shareTokenCanSeePhoto(token, name) {
  const listing = findByShareToken(token);
  return !!(listing && listing.status !== "hidden" && (listing.photos || []).includes(name));
}

function handleDeleteListing(res, id) {
  const existing = readRecord(OM_LISTINGS_DIR, id);
  if (!existing) return sendJSON(res, 404, { error: "Not found" });
  fs.unlinkSync(path.join(OM_LISTINGS_DIR, `${id}.json`));
  deletePhotos(existing.photos || []);
  sendJSON(res, 200, { ok: true });
}

async function handleUploadPhoto(req, res) {
  let buf;
  try {
    buf = await readRaw(req, MAX_PHOTO_BYTES);
  } catch (e) {
    return sendJSON(res, 413, { error: "Photo is too large" });
  }
  // JPEG magic bytes — the admin page converts every upload to JPEG first.
  if (buf.length < 3 || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) {
    return sendJSON(res, 400, { error: "Photo must be a JPEG" });
  }
  const name = `${crypto.randomBytes(12).toString("hex")}.jpg`;
  fs.writeFile(path.join(OM_PHOTOS_DIR, name), buf, (err) => {
    if (err) return sendJSON(res, 500, { error: "Could not save photo" });
    sendJSON(res, 200, { name });
  });
}

function handleGetPhoto(req, res, name, token) {
  if (!isPhotoName(name)) return send(res, 404, "Not found");
  if (!isAdmin(req) && !currentClient(req) && !readRecord(OM_ACCESS_DIR, token || "") && !shareCanSeePhoto(token, name) && !shareTokenCanSeePhoto(token, name)) {
    return send(res, 403, "Forbidden");
  }
  fs.readFile(path.join(OM_PHOTOS_DIR, name), (err, data) => {
    if (err) return send(res, 404, "Not found");
    res.writeHead(200, { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=86400" });
    res.end(data);
  });
}

async function handleCreateAccess(req, res) {
  const body = await readJSONBody(req, res);
  if (!body) return;
  const name = str(body.name, 120);
  if (!name) return sendJSON(res, 400, { error: "Enter the person's name" });
  // The id is the secret in their link, so it gets far more randomness than other ids.
  const id = `${slugify(name) || "buyer"}-${crypto.randomBytes(8).toString("hex")}`;
  const record = { id, createdAt: new Date().toISOString(), name, mobile: str(body.mobile, 40), views: 0, lastViewedAt: null };
  writeRecord(OM_ACCESS_DIR, record);
  sendJSON(res, 200, record);
}

function handleViewOffMarket(res, token) {
  const access = readRecord(OM_ACCESS_DIR, token);
  if (!access) return sendJSON(res, 404, { error: "This link is no longer active" });
  access.views = (access.views || 0) + 1;
  access.lastViewedAt = new Date().toISOString();
  writeRecord(OM_ACCESS_DIR, access);

  const order = { available: 0, under_offer: 1, sold: 2 };
  const listings = readJSONDir(OM_LISTINGS_DIR)
    .filter((l) => l.status !== "hidden" && !l.vantage)
    .sort((a, b) => order[a.status] - order[b.status]); // stable, so newest-first holds within each status
  sendJSON(res, 200, { name: access.name, listings });
}

/* ---------------- Client accounts ----------------
 * Clients are identified by their mobile number. They log in at /login with
 * their first name and mobile - a number we haven't seen registers a new
 * account, a known one must match the first name it was registered with.
 * Adam can also add clients himself in /admin, and saving an appraisal with
 * an owner mobile adds that owner. The portal (/portal) then shows, for that
 * mobile: their appraisals, their offers, and the off-market properties.
 */

const CLIENTS_DIR = path.join(DATA_DIR, "clients");
fs.mkdirSync(CLIENTS_DIR, { recursive: true });

const CLIENT_COOKIE = "client_session";
const CLIENT_COOKIE_MAX_AGE = 60 * 60 * 24 * 90; // 90 days

// Signs client session cookies. Persisted under DATA_DIR so sessions survive
// restarts without needing another environment variable.
const SESSION_SECRET = (() => {
  if (process.env.AGENT_SESSION_SECRET) return process.env.AGENT_SESSION_SECRET;
  const file = path.join(DATA_DIR, "session-secret");
  try {
    return fs.readFileSync(file, "utf8").trim();
  } catch (e) {
    const secret = crypto.randomBytes(32).toString("hex");
    fs.writeFileSync(file, secret, { mode: 0o600 });
    return secret;
  }
})();

function normEmail(v) {
  return str(v, 200).toLowerCase();
}

function isEmail(v) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
}

// Australian mobiles in one form, so "0412 345 678", "+61 412 345 678" and
// "61412345678" all match: 04xxxxxxxx. Returns "" if it isn't a mobile.
function normMobile(v) {
  let d = String(v == null ? "" : v).replace(/\D/g, "");
  if (d.startsWith("61") && d.length === 11) d = "0" + d.slice(2);
  if (d.length === 9 && d.startsWith("4")) d = "0" + d;
  return /^04\d{8}$/.test(d) ? d : "";
}

function firstNameOf(name) {
  return String(name || "").trim().split(/[\s&,]+/)[0].toLowerCase();
}

// Changing a client's name or mobile logs out their existing sessions.
function clientSig(client) {
  return crypto.createHmac("sha256", SESSION_SECRET).update(`${client.id}:${client.mobile}:${firstNameOf(client.name)}`).digest("hex");
}

function setClientCookie(req, res, value, maxAge) {
  const secure = req.headers["x-forwarded-proto"] === "https" ? "; Secure" : "";
  res.setHeader(
    "Set-Cookie",
    `${CLIENT_COOKIE}=${encodeURIComponent(value)}; Path=/adam; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`
  );
}

function startClientSession(req, res, client) {
  setClientCookie(req, res, `${client.id}.${clientSig(client)}`, CLIENT_COOKIE_MAX_AGE);
}

function currentClient(req) {
  const raw = parseCookies(req)[CLIENT_COOKIE] || "";
  const dot = raw.lastIndexOf(".");
  if (dot < 1) return null;
  const client = readRecord(CLIENTS_DIR, raw.slice(0, dot));
  if (!client || !client.mobile) return null;
  return safeEqual(raw.slice(dot + 1), clientSig(client)) ? client : null;
}

function findClientByMobile(mobile) {
  return mobile ? readJSONDir(CLIENTS_DIR).find((c) => c.mobile === mobile) || null : null;
}

// Appraisals for a client: the ones Adam ticked for them, plus any he
// prepared with their mobile as the owner's mobile.
function clientAppraisals(client) {
  const ticked = new Set(client.appraisalIds || []);
  return readJSONDir(APPRAISALS_DIR).filter((a) =>
    ticked.has(a.id) || (a.byAdmin && client.mobile && normMobile(a.data && a.data.client && a.data.client.mobile) === client.mobile));
}

// Offers for a client: made while logged in as them, or with their mobile.
function clientOffers(client) {
  return readJSONDir(OFFERS_DIR).filter((o) =>
    o.clientId === client.id || (client.mobile && normMobile(o.mobile) === client.mobile));
}

function publicClient(c) {
  return {
    id: c.id,
    createdAt: c.createdAt,
    name: c.name,
    email: c.email || "",
    mobile: c.mobile,
    source: c.source || "admin",
    appraisalIds: c.appraisalIds || [],
    linkedAppraisalIds: clientAppraisals(c).map((a) => a.id),
    offerCount: clientOffers(c).length,
    lastLoginAt: c.lastLoginAt || null,
    vantage: !!c.vantage,
  };
}

function cleanAppraisalIds(ids) {
  return Array.isArray(ids) ? ids.filter((id) => typeof id === "string" && /^[a-z0-9-]+$/i.test(id)).slice(0, 50) : [];
}

function newClient(name, mobile, fields) {
  const record = {
    id: `${slugify(name) || "client"}-${randomSuffix()}`,
    createdAt: new Date().toISOString(),
    name,
    mobile,
    email: "",
    appraisalIds: [],
    lastLoginAt: null,
    source: "admin",
    ...fields,
  };
  writeRecord(CLIENTS_DIR, record);
  return record;
}

async function handleCreateClient(req, res) {
  const body = await readJSONBody(req, res);
  if (!body) return;
  const name = str(body.name, 120);
  const mobile = normMobile(body.mobile);
  const email = normEmail(body.email);
  if (!name) return sendJSON(res, 400, { error: "Enter the client's name" });
  if (!mobile) return sendJSON(res, 400, { error: "Enter their mobile, e.g. 0412 345 678 — it's their login" });
  if (email && !isEmail(email)) return sendJSON(res, 400, { error: "That email doesn't look right" });
  if (findClientByMobile(mobile)) return sendJSON(res, 400, { error: "A client with that mobile already exists" });
  const record = newClient(name, mobile, { email, appraisalIds: cleanAppraisalIds(body.appraisalIds) });
  sendJSON(res, 200, publicClient(record));
}

async function handleUpdateClient(req, res, id) {
  const body = await readJSONBody(req, res);
  if (!body) return;
  const client = readRecord(CLIENTS_DIR, id);
  if (!client) return sendJSON(res, 404, { error: "Client not found" });
  if (body.name !== undefined) {
    const name = str(body.name, 120);
    if (!name) return sendJSON(res, 400, { error: "Enter the client's name" });
    client.name = name;
  }
  if (body.mobile !== undefined) {
    const mobile = normMobile(body.mobile);
    if (!mobile) return sendJSON(res, 400, { error: "Enter a valid mobile" });
    const other = findClientByMobile(mobile);
    if (other && other.id !== id) return sendJSON(res, 400, { error: "Another client already uses that mobile" });
    client.mobile = mobile;
  }
  if (body.email !== undefined) {
    const email = normEmail(body.email);
    if (email && !isEmail(email)) return sendJSON(res, 400, { error: "That email doesn't look right" });
    client.email = email;
  }
  if (body.appraisalIds !== undefined) client.appraisalIds = cleanAppraisalIds(body.appraisalIds);
  writeRecord(CLIENTS_DIR, client);
  sendJSON(res, 200, publicClient(client));
}

// Brute-force brake: anyone who knows a first name and mobile can log in, so
// limit guesses - 8 failures per mobile and 30 per IP address per 15 minutes.
const loginFailures = new Map();
const LOGIN_WINDOW_MS = 15 * 60 * 1000;

function tooManyFailures(key, max) {
  const f = loginFailures.get(key);
  if (!f || Date.now() - f.first > LOGIN_WINDOW_MS) return false;
  return f.count >= max;
}

function noteFailure(key) {
  const f = loginFailures.get(key);
  if (!f || Date.now() - f.first > LOGIN_WINDOW_MS) loginFailures.set(key, { first: Date.now(), count: 1 });
  else f.count += 1;
}

function clientIp(req) {
  return String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").split(",")[0].trim();
}

// One form does both: a new mobile registers, a known mobile logs in when
// the first name matches the one it was registered with.
async function handleClientLogin(req, res) {
  const body = await readJSONBody(req, res);
  if (!body) return;
  const firstName = str(body.firstName, 60);
  const mobile = normMobile(body.mobile);
  if (!firstName) return sendJSON(res, 400, { error: "Enter your first name" });
  if (!mobile) return sendJSON(res, 400, { error: "Enter your mobile number, e.g. 0412 345 678" });
  const ipKey = "ip:" + clientIp(req);
  if (tooManyFailures("m:" + mobile, 8) || tooManyFailures(ipKey, 30)) {
    return sendJSON(res, 429, { error: "Too many attempts — please wait 15 minutes or call Adam on 0407 739 919" });
  }

  let client = findClientByMobile(mobile);
  if (client && firstNameOf(client.name) !== firstNameOf(firstName)) {
    noteFailure("m:" + mobile);
    noteFailure(ipKey);
    return sendJSON(res, 401, { error: "That mobile is registered under a different first name. Check the spelling, or call Adam on 0407 739 919." });
  }
  const registered = !client;
  if (!client) client = newClient(firstName, mobile, { source: body.vantage === true ? "vantage" : "self" });
  // Logging in on the Vantage page makes the account a Vantage agent.
  if (body.vantage === true && !client.vantage) {
    client.vantage = true;
    client.vantageSince = new Date().toISOString();
  }
  client.lastLoginAt = new Date().toISOString();
  writeRecord(CLIENTS_DIR, client);
  startClientSession(req, res, client);
  sendJSON(res, 200, { ok: true, registered });
  if (registered) {
    sendFormEmail({
      subject: `New ${body.vantage === true ? "Vantage" : "client portal"} sign-up: ${client.name}`,
      title: `New ${body.vantage === true ? "Vantage" : "client portal"} sign-up`,
      rows: [["First name", client.name], ["Mobile", client.mobile]],
    });
  }
}

// Everything a logged-in client may see: only their own appraisals and
// offers, plus the off-market properties (hidden drafts excluded).
function handlePortal(req, res) {
  const client = currentClient(req);
  if (!client) return sendJSON(res, 401, { error: "Please log in" });

  const appraisals = clientAppraisals(client)
    .map((a) => ({ id: a.id, address: a.address, createdAt: a.createdAt }));

  const offers = clientOffers(client)
    .map((o) => ({
      id: o.id, createdAt: o.createdAt, address: o.address, purchasePrice: o.purchasePrice,
      initialDeposit: o.initialDeposit, balanceDeposit: o.balanceDeposit, balanceDepositPayableOn: o.balanceDepositPayableOn,
      finance: o.finance, financeDays: o.financeDays, pestBuilding: o.pestBuilding, pestBuildingDays: o.pestBuildingDays,
      settlement: o.settlement, settlementOther: o.settlementOther, otherTerms: o.otherTerms,
    }));

  const order = { available: 0, under_offer: 1, sold: 2 };
  const offMarket = readJSONDir(OM_LISTINGS_DIR)
    .filter((l) => l.status !== "hidden" && !l.vantage)
    .sort((a, b) => order[a.status] - order[b.status]);

  sendJSON(res, 200, { name: client.name, mobile: client.mobile, appraisals, offers, offMarket });
}

/* ---------------- Vantage ----------------
 * Exclusive off-market listings for agents in Adam's Vantage Network. Agents
 * register and log in at /vantage with first name + mobile, exactly like the
 * client login (it's the same account, flagged vantage). Each agent can share
 * a listing with their own clients: a share link (/vantage/s/:token) shows
 * that one listing as a brochure with no contact details, no login needed. Adam
 * sees every share and its views in /admin, and deleting a share revokes it.
 */

const LISTING_ORDER = { available: 0, under_offer: 1, sold: 2 };

function vantageListings() {
  return readJSONDir(OM_LISTINGS_DIR)
    .filter((l) => l.vantage && l.status !== "hidden")
    .sort((a, b) => LISTING_ORDER[a.status] - LISTING_ORDER[b.status]);
}

function vantageAgent(req, res) {
  const client = currentClient(req);
  if (!client) { sendJSON(res, 401, { error: "Please log in" }); return null; }
  if (!client.vantage) { sendJSON(res, 403, { error: "Log in on this page to join Vantage" }); return null; }
  return client;
}

function shareCanSeePhoto(token, name) {
  const share = readRecord(VANTAGE_SHARES_DIR, token || "");
  if (!share) return false;
  const listing = readRecord(OM_LISTINGS_DIR, share.listingId);
  return !!(listing && listing.vantage && (listing.photos || []).includes(name));
}

function handleVantage(req, res) {
  const agent = vantageAgent(req, res);
  if (!agent) return;
  const shares = readJSONDir(VANTAGE_SHARES_DIR).filter((s) => s.agentId === agent.id);
  const listings = vantageListings().map((l) => {
    const share = shares.find((s) => s.listingId === l.id);
    return { ...l, shareId: share ? share.id : null, shareViews: share ? share.views : 0 };
  });
  sendJSON(res, 200, { name: agent.name, mobile: agent.mobile, listings });
}

async function handleCreateShare(req, res) {
  const agent = vantageAgent(req, res);
  if (!agent) return;
  const body = await readJSONBody(req, res);
  if (!body) return;
  const listing = readRecord(OM_LISTINGS_DIR, String(body.listingId || ""));
  if (!listing || !listing.vantage || listing.status === "hidden") return sendJSON(res, 404, { error: "Listing not found" });
  // One link per agent per listing, so re-sharing gives the same link.
  const existing = readJSONDir(VANTAGE_SHARES_DIR).find((s) => s.agentId === agent.id && s.listingId === listing.id);
  if (existing) return sendJSON(res, 200, existing);
  const record = {
    // The id is the secret in the link, so it gets the same randomness as access links.
    id: `${slugify(listing.address) || "property"}-${crypto.randomBytes(8).toString("hex")}`,
    createdAt: new Date().toISOString(),
    agentId: agent.id, agentName: agent.name, agentMobile: agent.mobile,
    listingId: listing.id, address: listing.address,
    views: 0, lastViewedAt: null,
  };
  writeRecord(VANTAGE_SHARES_DIR, record);
  sendJSON(res, 200, record);
}

function handleViewShare(res, token) {
  const share = readRecord(VANTAGE_SHARES_DIR, token);
  const listing = share && readRecord(OM_LISTINGS_DIR, share.listingId);
  if (!share || !listing || !listing.vantage || listing.status === "hidden") {
    return sendJSON(res, 404, { error: "This link is no longer active" });
  }
  share.views = (share.views || 0) + 1;
  share.lastViewedAt = new Date().toISOString();
  writeRecord(VANTAGE_SHARES_DIR, share);
  // A clean brochure: no agent or Adam contact details, so agents can pass it
  // to their clients. Views are still counted against the agent's share.
  const { id, address, suburb, priceGuide, beds, baths, cars, land, floor, headline, description, highlights, location, videoUrl, status, photos } = listing;
  sendJSON(res, 200, { listing: { id, address, suburb, priceGuide, beds, baths, cars, land, floor, headline, description, highlights, location, videoUrl, status, photos } });
}

/* One-off import of records from the old standalone appraisal app. Admin
 * only; never overwrites a record that already exists here.
 */
async function handleImport(req, res) {
  let body;
  try {
    body = JSON.parse((await readRaw(req, 10 * 1024 * 1024)).toString("utf8"));
  } catch (e) {
    return sendJSON(res, 400, { error: "Invalid import" });
  }
  const result = {};
  const sets = [["appraisals", APPRAISALS_DIR], ["offers", OFFERS_DIR], ["offerLinks", OFFER_LINKS_DIR]];
  for (const [name, dir] of sets) {
    let added = 0, skipped = 0;
    for (const rec of Array.isArray(body[name]) ? body[name] : []) {
      if (!rec || !/^[a-z0-9-]+$/i.test(rec.id || "") || readRecord(dir, rec.id)) { skipped++; continue; }
      writeRecord(dir, name === "appraisals" ? { ...rec, byAdmin: true } : rec);
      added++;
    }
    result[name] = { added, skipped };
  }
  sendJSON(res, 200, result);
}

/* ---------------- Listing checklists ----------------
 * The Property Listing & Sales Checklist, one per property Adam lists. Stored
 * in Postgres and shared with the CRM's Listing Checklists page - see
 * server/listingChecklists.js.
 */

async function handleChecklists(req, res, id) {
  try {
    if (!id && req.method === "GET") {
      return sendJSON(res, 200, { template: checklists.TEMPLATE, listings: await checklists.list() });
    }
    if (!id && req.method === "POST") {
      const body = await readJSONBody(req, res);
      if (!body) return;
      return sendJSON(res, 200, await checklists.create(body));
    }
    if (id && req.method === "PUT") {
      const body = await readJSONBody(req, res);
      if (!body) return;
      return sendJSON(res, 200, await checklists.update(id, body));
    }
    if (id && req.method === "DELETE") {
      await checklists.remove(id);
      return sendJSON(res, 200, { ok: true });
    }
    sendJSON(res, 405, { error: "Method not allowed" });
  } catch (err) {
    if (!err.status) console.error("Checklist error:", err);
    sendJSON(res, err.status || 500, { error: err.status ? err.message : "Could not save - please try again" });
  }
}

// Admin delete for any stored record. The id pattern keeps the path inside dir.
function handleDelete(res, dir, id) {
  if (!/^[a-z0-9-]+$/i.test(id)) return sendJSON(res, 400, { error: "Invalid id" });
  fs.unlink(path.join(dir, `${id}.json`), (err) => {
    if (err) return sendJSON(res, 404, { error: "Not found" });
    sendJSON(res, 200, { ok: true });
  });
}

const DELETABLE = { appraisals: APPRAISALS_DIR, offers: OFFERS_DIR, "offer-links": OFFER_LINKS_DIR, "off-market/access": OM_ACCESS_DIR, clients: CLIENTS_DIR, "vantage/shares": VANTAGE_SHARES_DIR };

// Mounted with app.use("/adam", ...), so req.url arrives with /adam stripped.
module.exports = function handleAgent(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  let pathname = decodeURIComponent(url.pathname);

  if (pathname === "/health") return send(res, 200, "ok");

  if (pathname === "/api/appraisals" && req.method === "POST") {
    return handleSaveAppraisal(req, res);
  }
  if (pathname === "/api/admin/login" && req.method === "POST") {
    return handleAdminLogin(req, res);
  }
  if (pathname === "/api/admin/logout" && req.method === "POST") {
    setAdminCookie(req, res, "", 0);
    return sendJSON(res, 200, { ok: true });
  }
  if (pathname === "/api/admin/me" && req.method === "GET") {
    return sendJSON(res, 200, { admin: isAdmin(req), configured: !!ADMIN_PASSWORD });
  }

  const deleteMatch = pathname.match(/^\/api\/(appraisals|offers|offer-links|off-market\/access|clients|vantage\/shares)\/([^/]+)$/);
  if (deleteMatch && req.method === "DELETE") {
    if (!isAdmin(req)) return sendJSON(res, 401, { error: "Admin login required" });
    return handleDelete(res, DELETABLE[deleteMatch[1]], deleteMatch[2]);
  }

  // Listing checklists are admin-only.
  const checklistMatch = pathname.match(/^\/api\/checklists(?:\/([^/]+))?$/);
  if (checklistMatch) {
    if (!isAdmin(req)) return sendJSON(res, 401, { error: "Admin login required" });
    return handleChecklists(req, res, checklistMatch[1]);
  }

  // Client accounts. Admin manages them; clients only reach their own portal.
  if (pathname === "/api/clients" && req.method === "GET") {
    if (!isAdmin(req)) return sendJSON(res, 401, { error: "Admin login required" });
    return sendJSON(res, 200, readJSONDir(CLIENTS_DIR).map(publicClient));
  }
  if (pathname === "/api/clients" && req.method === "POST") {
    if (!isAdmin(req)) return sendJSON(res, 401, { error: "Admin login required" });
    return handleCreateClient(req, res);
  }
  const clientMatch = pathname.match(/^\/api\/clients\/([a-z0-9-]+)$/i);
  if (clientMatch && req.method === "PUT") {
    if (!isAdmin(req)) return sendJSON(res, 401, { error: "Admin login required" });
    return handleUpdateClient(req, res, clientMatch[1]);
  }
  if (pathname === "/api/admin/import" && req.method === "POST") {
    if (!isAdmin(req)) return sendJSON(res, 401, { error: "Admin login required" });
    return handleImport(req, res);
  }
  if (pathname === "/api/client/login" && req.method === "POST") return handleClientLogin(req, res);
  if (pathname === "/api/client/logout" && req.method === "POST") {
    setClientCookie(req, res, "", 0);
    return sendJSON(res, 200, { ok: true });
  }
  if (pathname === "/api/client/me" && req.method === "GET") {
    const c = currentClient(req);
    return sendJSON(res, 200, { client: c ? { name: c.name, email: c.email || "", mobile: c.mobile } : null });
  }
  if (pathname === "/api/client/portal" && req.method === "GET") return handlePortal(req, res);
  if (pathname === "/login" || pathname === "/login/") pathname = "/login.html";
  if (pathname === "/register" || /^\/set-password\/[a-f0-9]+$/.test(pathname)) pathname = "/login.html"; // old invite links
  if (pathname === "/portal" || pathname === "/portal/") pathname = "/portal.html";

  // Vantage: agents' listings + share links. Adam lists every share.
  if (pathname === "/api/vantage" && req.method === "GET") return handleVantage(req, res);
  if (pathname === "/api/vantage/share" && req.method === "POST") return handleCreateShare(req, res);
  if (pathname === "/api/vantage/shares" && req.method === "GET") {
    if (!isAdmin(req)) return sendJSON(res, 401, { error: "Admin login required" });
    return sendJSON(res, 200, readJSONDir(VANTAGE_SHARES_DIR));
  }
  const sharedMatch = pathname.match(/^\/api\/vantage\/shared\/([a-z0-9-]+)$/i);
  if (sharedMatch && req.method === "GET") return handleViewShare(res, sharedMatch[1]);
  if (/^\/vantage(\/|\/[a-z0-9-]+|\/s\/[a-z0-9-]+)?$/i.test(pathname)) pathname = "/vantage.html";

  // Offer links + offers. Creating links and reading offers is admin-only;
  // buyers can only look up a single link and submit an offer against it.
  if (pathname === "/api/offer-links" && req.method === "POST") {
    if (!isAdmin(req)) return sendJSON(res, 401, { error: "Admin login required" });
    return handleCreateOfferLink(req, res);
  }
  if (pathname === "/api/offer-links" && req.method === "GET") {
    if (!isAdmin(req)) return sendJSON(res, 401, { error: "Admin login required" });
    return sendJSON(res, 200, readJSONDir(OFFER_LINKS_DIR));
  }
  const linkMatch = pathname.match(/^\/api\/offer-links\/([a-z0-9-]+)$/i);
  if (linkMatch && req.method === "GET") {
    const link = readOfferLink(linkMatch[1]);
    if (!link) return sendJSON(res, 404, { error: "Not found" });
    return sendJSON(res, 200, { id: link.id, address: link.address, agent: link.agent });
  }
  if (pathname === "/api/offers" && req.method === "POST") {
    return handleSubmitOffer(req, res);
  }
  if (pathname === "/api/offers" && req.method === "GET") {
    if (!isAdmin(req)) return sendJSON(res, 401, { error: "Admin login required" });
    return sendJSON(res, 200, readJSONDir(OFFERS_DIR));
  }
  if (pathname === "/offer" || /^\/offer\/[a-z0-9-]+$/i.test(pathname)) {
    pathname = "/offer.html";
  }

  // Off-market: listings, photos and access links are admin-managed; buyers
  // only reach /api/off-market/view/:token and photos via their token.
  if (pathname.startsWith("/api/off-market/")) {
    const viewMatch = pathname.match(/^\/api\/off-market\/view\/([a-z0-9-]+)$/i);
    if (viewMatch && req.method === "GET") return handleViewOffMarket(res, viewMatch[1]);
    const propertyMatch = pathname.match(/^\/api\/off-market\/property\/([a-z0-9-]+)$/i);
    if (propertyMatch && req.method === "GET") return handleViewProperty(res, propertyMatch[1]);
    const photoMatch = pathname.match(/^\/api\/off-market\/photos\/([^/]+)$/);
    if (photoMatch && req.method === "GET") return handleGetPhoto(req, res, photoMatch[1], url.searchParams.get("t"));

    if (!isAdmin(req)) return sendJSON(res, 401, { error: "Admin login required" });
    if (pathname === "/api/off-market/listings" && req.method === "GET") return sendJSON(res, 200, adminListings());
    if (pathname === "/api/off-market/listings" && req.method === "POST") return handleSaveListing(req, res, null);
    const listingMatch = pathname.match(/^\/api\/off-market\/listings\/([a-z0-9-]+)$/i);
    if (listingMatch && req.method === "PUT") return handleSaveListing(req, res, listingMatch[1]);
    if (listingMatch && req.method === "DELETE") return handleDeleteListing(res, listingMatch[1]);
    const newLinkMatch = pathname.match(/^\/api\/off-market\/listings\/([a-z0-9-]+)\/new-link$/i);
    if (newLinkMatch && req.method === "POST") return handleNewShareLink(res, newLinkMatch[1]);
    if (pathname === "/api/off-market/photos" && req.method === "POST") return handleUploadPhoto(req, res);
    if (pathname === "/api/off-market/access" && req.method === "GET") return sendJSON(res, 200, readJSONDir(OM_ACCESS_DIR));
    if (pathname === "/api/off-market/access" && req.method === "POST") return handleCreateAccess(req, res);
    return sendJSON(res, 404, { error: "Not found" });
  }
  if (/^\/(off-market|property)\/[a-z0-9-]+$/i.test(pathname)) {
    pathname = "/off-market.html";
  }

  // The list exposes every client's name and address, so it's admin-only.
  // Individual appraisals (/api/appraisals/:id) stay public — the unguessable
  // id in the link is what the client uses to open it.
  if (pathname === "/api/appraisals" && req.method === "GET") {
    if (!isAdmin(req)) return sendJSON(res, 401, { error: "Admin login required" });
    return handleListAppraisals(req, res);
  }
  const signupMatch = pathname.match(/^\/api\/appraisals\/([a-z0-9-]+)\/summer-signup$/i);
  if (signupMatch && req.method === "POST") {
    return handleSummerSignup(req, res, signupMatch[1]);
  }
  const apiMatch = pathname.match(/^\/api\/appraisals\/([a-z0-9-]+)$/i);
  if (apiMatch && req.method === "GET") {
    return handleGetAppraisal(req, res, apiMatch[1]);
  }

  // Short appraisal links (/a/:id) serve the same static page; client-side JS
  // detects the /a/ path and fetches the data from the API above.
  if (/^\/a\/[a-z0-9-]+$/i.test(pathname)) {
    pathname = "/appraisal-tool.html";
  }

  // Home is the agent profile page; the builder lives at /appraisal-tool.html.
  if (pathname === "/") pathname = "/index.html";
  if (pathname === "/admin" || pathname === "/admin/") pathname = "/admin.html";

  // Resolve within PUBLIC_DIR only — no path traversal outside it.
  const filePath = path.normalize(path.join(PUBLIC_DIR, pathname));
  if (!filePath.startsWith(PUBLIC_DIR)) return send(res, 403, "Forbidden");

  fs.readFile(filePath, (err, data) => {
    if (err) return send(res, 404, "Not found");
    const ext = path.extname(filePath).toLowerCase();
    send(res, 200, data, MIME[ext] || "application/octet-stream");
  });
};

// Deal Maker (server/crm/routes/dealMaker.js) reads the off-market properties
// from here, so they stay in one place. Same list the Off-Market admin sees.
module.exports.offMarketListings = adminListings;
