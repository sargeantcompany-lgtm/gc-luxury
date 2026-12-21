// Run with: npm test
const test = require("node:test");
const assert = require("node:assert/strict");
const L = require("./logic");
const { prefillFromDetails } = require("../crm/routes/dealMaker.js");

test("reads the price formats Adam uses", () => {
  assert.deepEqual(L.parsePrice("$3M"), { min: 3000000, max: 3000000 });
  assert.deepEqual(L.parsePrice("$3,000,000"), { min: 3000000, max: 3000000 });
  assert.deepEqual(L.parsePrice("Offers over $2.9M"), { min: 2900000, max: 2900000 });
  assert.deepEqual(L.parsePrice("$2.8M - $3.1M"), { min: 2800000, max: 3100000 });
  assert.deepEqual(L.parsePrice("2.8-3.1m"), { min: 2800000, max: 3100000 });
  assert.deepEqual(L.parsePrice("$950k"), { min: 950000, max: 950000 });
  assert.deepEqual(L.parsePrice("Expressions of interest from $4.25 million"), { min: 4250000, max: 4250000 });
});

test("never guesses a price it can't read", () => {
  for (const t of ["", null, undefined, "Contact agent", "EOI", "3.5", "Price on application"]) {
    assert.equal(L.parsePrice(t), null, String(t));
  }
});

test("reads beds as text", () => {
  assert.equal(L.parseBeds("4"), 4);
  assert.equal(L.parseBeds("4+"), 4);
  assert.equal(L.parseBeds("5 bed"), 5);
  assert.equal(L.parseBeds(""), null);
  assert.equal(L.parseBeds("Studio"), null);
});

test("phone numbers written differently are the same", () => {
  const a = L.normalisePhone("0412 345 678");
  assert.equal(a, "0412345678");
  assert.equal(L.normalisePhone("0412345678"), a);
  assert.equal(L.normalisePhone("+61412345678"), a);
  assert.equal(L.normalisePhone("+61 412 345 678"), a);
  assert.equal(L.normalisePhone("61412345678"), a);
  assert.notEqual(L.normalisePhone("+64 21 727 238"), a);
});

test("reads do-not-contact notes from Working List text", () => {
  assert.equal(L.dncFromText("On DNCR"), true);
  assert.equal(L.dncFromText("Unsubscribed from SMS"), true);
  assert.equal(L.dncFromText("Do not call after 6pm? no - do not contact"), true);
  assert.equal(L.dncFromText("Wants: Broadbeach Waters · ~$5M · 5 bed"), false);
  assert.equal(L.dncFromText(""), false);
});

const buyer = { budget_max: 3200000, areas: ["Sorrento", "Broadbeach Waters"], beds_min: 4 };

test("strong match: in budget, wanted suburb, enough beds", () => {
  const m = L.matchScore(buyer, { priceGuide: "$3M", suburb: "Broadbeach Waters", beds: "4" });
  assert.equal(m.score, 100);
  assert.equal(m.level, "strong");
  assert.equal(m.label, "Strong match");
  assert.ok(m.reasons.includes("In budget"));
});

test("up to 10% over budget scores 25 for price", () => {
  const m = L.matchScore(buyer, { priceGuide: "$3.4M", suburb: "Sorrento", beds: "5" });
  assert.equal(m.score, 75); // 25 + 30 + 20
  assert.equal(m.level, "possible");
});

test("more than 10% over budget is always Over budget", () => {
  const m = L.matchScore(buyer, { priceGuide: "$3.6M", suburb: "Sorrento", beds: "6" });
  assert.equal(m.level, "over");
  assert.equal(m.label, "Over budget");
});

test("a property with no price is never Strong and says what's missing", () => {
  const m = L.matchScore(buyer, { priceGuide: "", suburb: "Sorrento", beds: "5" });
  assert.notEqual(m.level, "strong");
  assert.ok(m.missing.includes("price"));
});

test("a buyer with no budget or beds is never Strong", () => {
  const m = L.matchScore({ areas: ["Sorrento"] }, { priceGuide: "$3M", suburb: "Sorrento", beds: "4" });
  assert.equal(m.score, 100);
  assert.equal(m.level, "possible");
  assert.deepEqual(m.missing, ["budget", "beds wanted"]);
});

test("wrong suburb and too few beds is Weak", () => {
  const m = L.matchScore(buyer, { priceGuide: "$5M", suburb: "Bundall", beds: "3" });
  assert.equal(m.level, "over");
  const w = L.matchScore({ ...buyer, budget_max: null }, { priceGuide: "$3M", suburb: "Bundall", beds: "3" });
  assert.equal(w.level, "weak");
});

test("Working List details pre-fill a buyer", () => {
  const p = prefillFromDetails("Wants: Broadbeach Waters; Chevron Island · $2.60M - $3.50M · 5 bed · House · Last active 09/12/2026");
  assert.deepEqual(p, { budget_min: 2600000, budget_max: 3500000, areas: ["Broadbeach Waters", "Chevron Island"], beds_min: 5 });
});

test("Do these next: due first, then interested, quiet, strong; at most three", () => {
  const now = new Date("2026-12-21T02:00:00Z");
  const people = [
    { id: 1, role: "buyer", name: "Olivia", status: "active", next_action: "Call", next_action_at: "2026-12-21", last_contact_at: "2026-12-20T00:00:00Z", ...buyer },
    { id: 2, role: "buyer", name: "Marcus", status: "active", last_contact_at: "2026-12-10T00:00:00Z", budget_max: 5000000, areas: ["Isle of Capri"], beds_min: 5 },
    { id: 3, role: "seller", name: "Grace", status: "active", last_contact_at: "2026-12-01T00:00:00Z" },
  ];
  const properties = [{ id: "p1", address: "5 Mockup Ave", suburb: "Isle of Capri", priceGuide: "$4.8M", beds: "5", inDock: true }];
  const matches = [{ id: 9, buyer_id: 1, listing_ref: "p1", step: "interested" }];
  const todos = L.nextActions({ people, matches, properties, now });
  assert.equal(todos.length, 3);
  assert.deepEqual(todos.map((t) => t.kind), ["due", "inspect", "quiet"]);
  const later = L.nextActions({ people, matches, properties, now, dismissed: new Set(todos.map((t) => t.key)) });
  assert.ok(later.some((t) => t.kind === "strong" && t.person_id === 2));
});
