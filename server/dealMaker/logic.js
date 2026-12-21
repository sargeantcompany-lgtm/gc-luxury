// Deal Maker: the rules, kept apart from the database so they can be tested.
// Prices and beds on off-market listings are free text, so everything here
// reads them safely and returns null rather than guessing.

const STEPS = ["linked", "sent", "interested", "inspecting", "offer", "done", "passed"];
const PASSED_REASONS = ["price", "location", "house", "timing", "other"];
const REMOVE_REASONS = ["deal_done", "paused", "not_proceeding"];
const AUTHORITY = ["signed", "other_agent", "not_confirmed"];
const TIME_ZONE = "Australia/Brisbane";

// "$3M", "$3,000,000", "Offers over $2.9M", "$2.8M - $3.1M", "$950k", "2.8-3.1m".
// Returns { min, max } in dollars, or null if no price can be read.
function parsePrice(text) {
  const s = String(text ?? "").toLowerCase().replace(/,/g, "").replace(/\s+/g, " ").trim();
  if (!s) return null;
  const re = /\$?\s*(\d+(?:\.\d+)?)\s*(m|mil|million|k|thousand)?\b/g;
  const found = [];
  let m;
  while ((m = re.exec(s))) found.push({ n: Number(m[1]), unit: m[2] || "" });
  if (!found.length) return null;
  // "2.8-3.1m": a bare first number takes the unit of the next one.
  for (let i = 0; i < found.length - 1; i++) {
    if (!found[i].unit && found[i + 1].unit && found[i].n < 1000) found[i].unit = found[i + 1].unit;
  }
  const dollars = found.map(({ n, unit }) => {
    if (/^m/.test(unit)) return Math.round(n * 1e6);
    if (unit === "k" || unit === "thousand") return Math.round(n * 1e3);
    return n >= 100000 ? Math.round(n) : null; // a bare "3.5" could mean anything: don't guess
  }).filter((n) => n && n > 0);
  if (!dollars.length) return null;
  const two = dollars.slice(0, 2);
  return { min: Math.min(...two), max: Math.max(...two) };
}

// "4", "4+", "5 bed", "5 bedrooms" -> 4/4/5/5. Anything else -> null.
function parseBeds(text) {
  const m = String(text ?? "").match(/\d+/);
  if (!m) return null;
  const n = Number(m[0]);
  return n > 0 && n < 50 ? n : null;
}

// 0412 345 678, 0412345678, +61412345678 and 61412345678 are all "0412345678".
function normalisePhone(text) {
  let d = String(text ?? "").replace(/[^\d+]/g, "");
  if (d.startsWith("+")) d = d.slice(1);
  if (d.startsWith("61") && d.length === 11) d = "0" + d.slice(2);
  return d.replace(/\D/g, "");
}

// Working List keeps do-not-contact notes as free text in details.
const DNC_TEXT = /\bDNCR?\b|do[\s-]*not[\s-]*(?:call|contact|text|sms)|unsubscri|opt(?:ed)?[\s-]*out/i;
function dncFromText(text) {
  return DNC_TEXT.test(String(text ?? ""));
}

const cleanSuburb = (s) => String(s ?? "").toLowerCase().replace(/[^a-z]+/g, " ").trim();

function splitAreas(text) {
  return [...new Set(String(text ?? "").split(/[,;/\n]|\band\b/i).map((s) => s.trim()).filter(Boolean))].slice(0, 30);
}

const money = (n) => (n >= 1e6 ? `$${(n / 1e6).toFixed(n % 1e5 ? 2 : 1).replace(/\.?0+$/, "")}M` : `$${Math.round(n / 1e3)}k`);

// How well a property suits a buyer. buyer: { budget_max, areas, beds_min };
// property: { priceGuide, suburb, beds }.
function matchScore(buyer, property) {
  const price = parsePrice(property.priceGuide);
  const beds = parseBeds(property.beds);
  const budget = Number(buyer.budget_max) || null;
  const areas = (buyer.areas || []).map(cleanSuburb).filter(Boolean);
  const bedsMin = Number(buyer.beds_min) || null;

  const reasons = [];
  const missing = [];
  let earned = 0;
  let possible = 0;

  if (price && budget) {
    possible += 50;
    if (price.min > budget * 1.1) {
      return { score: 0, label: "Over budget", level: "over", reasons: [`${money(price.min)} is over their ${money(budget)} budget`], missing: [] };
    }
    if (price.min <= budget) { earned += 50; reasons.push("In budget"); }
    else { earned += 25; reasons.push("Up to 10% over budget"); }
  } else {
    missing.push(price ? "budget" : "price");
  }

  if (areas.length && property.suburb) {
    possible += 30;
    if (areas.includes(cleanSuburb(property.suburb))) { earned += 30; reasons.push(`Wants ${property.suburb}`); }
    else reasons.push(`${property.suburb} isn't one of their areas`);
  } else {
    missing.push(areas.length ? "suburb" : "areas");
  }

  if (beds && bedsMin) {
    possible += 20;
    if (beds >= bedsMin) { earned += 20; reasons.push(`${beds} beds (wants ${bedsMin}+)`); }
    else reasons.push(`Only ${beds} beds (wants ${bedsMin}+)`);
  } else {
    missing.push(beds ? "beds wanted" : "beds");
  }

  const score = possible ? Math.round((earned / possible) * 100) : 0;
  let level = score >= 80 ? "strong" : score >= 50 ? "possible" : "weak";
  // A match with something unknown is never called Strong.
  if (missing.length && level === "strong") level = "possible";
  if (!possible) level = "unknown";
  const label = { strong: "Strong match", possible: "Possible", weak: "Weak", unknown: "Not enough to go on" }[level];
  return { score, label, level, reasons, missing };
}

// Today's date in Brisbane as YYYY-MM-DD.
function todayISO(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

function daysSince(when, now = new Date()) {
  if (!when) return null;
  const a = todayISO(new Date(when));
  const b = todayISO(now);
  return Math.max(0, Math.round((Date.parse(b) - Date.parse(a)) / 86400000));
}

// Up to three things to do, most urgent first. people/matches/properties are
// what GET /api/deal-maker returns; dismissed is a Set of todo keys Adam has
// marked done recently.
function nextActions({ people, matches, properties, dismissed = new Set(), now = new Date() }) {
  const today = todayISO(now);
  const out = [];
  const add = (item) => { if (!dismissed.has(item.key)) out.push(item); };
  const active = people.filter((p) => p.status === "active");

  for (const p of active) {
    if (p.next_action && p.next_action_at && String(p.next_action_at).slice(0, 10) <= today) {
      const overdue = String(p.next_action_at).slice(0, 10) < today;
      add({ key: `due:${p.id}:${String(p.next_action_at).slice(0, 10)}`, kind: "due", rank: 1, person_id: p.id,
        text: `${overdue ? "Overdue" : "Today"}: ${p.next_action} (${p.name})` });
    }
  }
  const inspecting = new Set(matches.filter((m) => ["inspecting", "offer", "done"].includes(m.step)).map((m) => m.buyer_id));
  for (const m of matches) {
    if (m.step !== "interested" || inspecting.has(m.buyer_id)) continue;
    const p = active.find((x) => x.id === m.buyer_id);
    const prop = properties.find((x) => x.id === m.listing_ref);
    if (p) add({ key: `inspect:${m.id}`, kind: "inspect", rank: 2, person_id: p.id, match_id: m.id,
      text: `Book an inspection: ${p.name} is interested in ${prop ? prop.address : "a property"}` });
  }
  for (const p of active) {
    const d = daysSince(p.last_contact_at || p.created_at, now);
    if (d !== null && d > 7) add({ key: `quiet:${p.id}:${today}`, kind: "quiet", rank: 3, person_id: p.id,
      text: `Contact ${p.name}: ${d} days since last contact` });
  }
  for (const p of active.filter((x) => x.role === "buyer")) {
    const linked = new Set(matches.filter((m) => m.buyer_id === p.id).map((m) => m.listing_ref));
    for (const prop of properties.filter((x) => x.inDock && !linked.has(x.id))) {
      if (matchScore(p, prop).level === "strong") {
        add({ key: `strong:${p.id}:${prop.id}`, kind: "strong", rank: 4, person_id: p.id, listing_ref: prop.id,
          text: `Strong match: send ${prop.address} to ${p.name}` });
      }
    }
  }
  return out.sort((a, b) => a.rank - b.rank).slice(0, 3);
}

module.exports = {
  STEPS, PASSED_REASONS, REMOVE_REASONS, AUTHORITY,
  parsePrice, parseBeds, normalisePhone, dncFromText, splitAreas, matchScore,
  todayISO, daysSince, nextActions, money,
};
