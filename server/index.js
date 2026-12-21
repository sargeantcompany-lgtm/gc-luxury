require("dotenv").config();
const path = require("path");
const fs = require("fs");
const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const morgan = require("morgan");
const { ensureSchema, query } = require("./db");
const { sendFormEmail } = require("./notify");

const brandsRouter = require("./crm/routes/brands");
const contactsRouter = require("./crm/routes/contacts");
const campaignsRouter = require("./crm/routes/campaigns");
const templatesRouter = require("./crm/routes/templates");
const activityRouter = require("./crm/routes/activity");
const settingsRouter = require("./crm/routes/settings");
const gcListingsRouter = require("./crm/routes/gcListings");
const gcBlogRouter = require("./crm/routes/gcBlog");
const listingChecklistsRouter = require("./crm/routes/listingChecklists");
const workingListRouter = require("./crm/routes/workingList");
const dealMakerRouter = require("./crm/routes/dealMaker");
const doNotContactRouter = require("./crm/routes/doNotContact");
const { requireAdmin: requireCrmAdmin } = require("./crm/adminAuth");
const connectorBuyerRouter = require("./connector/routes/buyer");
const connectorAdminListingsRouter = require("./connector/routes/adminListings");
const connectorAdminValuationsRouter = require("./connector/routes/adminValuations");
const connectorAdminBuyersRouter = require("./connector/routes/adminBuyers");
const handleAgent = require("./agent");

const app = express();
const PORT = process.env.PORT || 3000;
const isProd = process.env.NODE_ENV === "production";

const ADMIN_DIST = path.join(__dirname, "..", "admin-frontend", "dist");
const CONNECTOR_DIST = path.join(__dirname, "..", "connector-frontend", "dist");
const CLIENT_DIR = path.join(__dirname, "..", "client");

app.use(helmet({ crossOriginResourcePolicy: false, contentSecurityPolicy: false }));
if (!isProd) {
  app.use(cors({
    origin: [process.env.FRONTEND_URL || "http://localhost:5173", "http://localhost:3000"],
    credentials: true,
  }));
}
app.use(morgan(isProd ? "combined" : "dev"));

// Adam Sargeant's appraisal / offer / off-market tools, under /adam. His intro
// page is the site homepage (client/index.html), so /adam itself redirects
// there. Mounted before the body parsers because it reads raw bodies itself.
app.use("/adam", (req, res) => {
  if (req.path === "/" || req.path === "/index.html") return res.redirect(301, "/");
  handleAgent(req, res);
});

app.use(express.json({ limit: "50mb" }));
app.use(express.urlencoded({ extended: true, limit: "50mb" }));

// GC Luxury public marketing site. The Pre-List Kit flipbook lives on the
// Going to the Market page (formerly How to Sell); keep old links working.
app.get("/pre-list-kit.html", (req, res) => res.redirect(301, "/going-to-the-market.html#pre-list-kit"));
app.get("/how-to-sell.html", (req, res) => res.redirect(301, "/going-to-the-market.html"));
// Placeholder until the Vantage page is built.
app.get("/vantage", (req, res) => res.redirect(302, "/vantage-network.html"));
app.get("/summer-auction-experience/:token", async (req, res) => {
  const token = String(req.params.token || "");
  if (!/^[a-f0-9]{64}$/.test(token)) return res.sendStatus(404);

  try {
    const result = await query(
      "SELECT 1 FROM working_list_private_pages WHERE page_key = $1 AND token = $2",
      ["summer-auction-experience-letter", token]
    );
    if (!result.rowCount) return res.sendStatus(404);

    res.set("X-Robots-Tag", "noindex, nofollow, noarchive");
    res.set("Cache-Control", "private, no-store");
    res.set("Referrer-Policy", "no-referrer");
    res.sendFile(path.join(__dirname, "private-pages", "summer-auction-experience-letter.html"));
  } catch (error) {
    console.error("Could not load the private Summer Auction Experience page:", error);
    res.sendStatus(500);
  }
});
app.use(express.static(CLIENT_DIR));

// CRM admin (built React app), served under /admin
if (fs.existsSync(ADMIN_DIST)) {
  app.use("/admin", express.static(ADMIN_DIST));
}

// The Connector buyer portal (built React app), served under /connector
if (fs.existsSync(CONNECTOR_DIST)) {
  app.use("/connector", express.static(CONNECTOR_DIST));
}

// CRM API (key-gated — see server/crm/adminAuth.js)
app.use("/api/brands", requireCrmAdmin, brandsRouter);
app.use("/api/contacts", requireCrmAdmin, contactsRouter);
app.use("/api/campaigns", requireCrmAdmin, campaignsRouter);
app.use("/api/templates", requireCrmAdmin, templatesRouter);
app.use("/api/activity", requireCrmAdmin, activityRouter);
app.use("/api/settings", requireCrmAdmin, settingsRouter);
app.use("/api/listing-checklists", requireCrmAdmin, listingChecklistsRouter);
app.use("/api/working-list", requireCrmAdmin, workingListRouter);
app.use("/api/deal-maker", requireCrmAdmin, dealMakerRouter);
app.use("/api/do-not-contact", requireCrmAdmin, doNotContactRouter);

// GC Luxury public listings - GET is public (read by the marketing site),
// write routes are admin-gated inside the router itself.
app.use("/api/gc-listings", gcListingsRouter);

// GC Luxury blog - published posts are public, drafts and writes are
// admin-gated inside the router itself.
app.use("/api/gc-blog", gcBlogRouter);

// The Connector API
app.use("/api/connector", connectorBuyerRouter);
app.use("/api/connector/admin", connectorAdminListingsRouter);
app.use("/api/connector/admin", connectorAdminValuationsRouter);
app.use("/api/connector/admin", connectorAdminBuyersRouter);

// Trackable join links, e.g. /join?src=blackcard -> /connector/?src=blackcard
app.get("/join", (req, res) => {
  const src = req.query.src ? `?src=${encodeURIComponent(req.query.src)}` : "";
  res.redirect(`/connector/${src}`);
});

app.get("/api/health", async (req, res) => {
  try {
    await query("SELECT 1");
    res.json({ status: "ok", db: "connected", time: new Date().toISOString() });
  } catch (err) {
    res.status(500).json({ status: "error", db: "disconnected", error: err.message });
  }
});

// GC Luxury enquiry form -> lands as a CRM contact under the "GC Luxury" brand
app.post("/api/enquiries", async (req, res) => {
  const { fullName, email, phone, propertyType, priceRange, locations, message } = req.body;

  if (!fullName || !email) {
    return res.status(400).json({ status: "error", message: "Full name and email are required." });
  }

  try {
    const brandResult = await query("SELECT id FROM brands WHERE name = $1", ["GC Luxury"]);
    const brandId = brandResult.rows[0]?.id || null;

    const [firstName, ...rest] = fullName.trim().split(/\s+/);
    const lastName = rest.join(" ");

    const customFields = {
      property_type: propertyType || null,
      price_range: priceRange || null,
      locations: locations || null,
    };

    const contactResult = await query(
      `INSERT INTO contacts (brand_id, first_name, last_name, email, phone, source, pipeline_stage, custom_fields)
       VALUES ($1, $2, $3, $4, $5, 'Website', 'New', $6)
       RETURNING id`,
      [brandId, firstName || fullName, lastName, email, phone || null, JSON.stringify(customFields)]
    );
    const contactId = contactResult.rows[0].id;

    const noteLines = [];
    if (propertyType) noteLines.push(`Property type: ${propertyType}`);
    if (priceRange) noteLines.push(`Price range: ${priceRange}`);
    if (locations) noteLines.push(`Preferred location(s): ${locations}`);
    if (message) noteLines.push(`Message: ${message}`);

    if (noteLines.length) {
      await query(
        "INSERT INTO contact_notes (contact_id, note, created_by) VALUES ($1, $2, $3)",
        [contactId, noteLines.join("\n"), "Website Enquiry"]
      );
    }

    await query(
      `INSERT INTO activity_log (contact_id, brand_id, type, description)
       VALUES ($1, $2, 'contact_created', $3)`,
      [contactId, brandId, `New enquiry from GC Luxury website: ${fullName}`]
    );

    console.log("New enquiry saved as contact:", contactId);
    res.status(201).json({ status: "ok" });

    // appraisal.html tags its enquiries in the message (see client/app.js).
    const kind = (message || "").startsWith("Appraisal request") ? "appraisal request" : "website enquiry";
    sendFormEmail({
      subject: `New ${kind}: ${fullName}`,
      title: `New ${kind}`,
      subtitle: fullName,
      rows: [
        ["Name", fullName],
        ["Email", email],
        ["Phone", phone],
        ["Property type", propertyType],
        ["Price range", priceRange],
        ["Preferred location(s)", locations],
        ["Message", message],
      ],
      replyTo: email,
    });
  } catch (err) {
    console.error("Failed to save enquiry:", err);
    res.status(500).json({ status: "error", message: "Failed to save enquiry." });
  }
});

// SPA fallback for the CRM admin app
if (fs.existsSync(ADMIN_DIST)) {
  app.get("/admin/*splat", (req, res) => {
    res.sendFile(path.join(ADMIN_DIST, "index.html"));
  });
}

// SPA fallback for The Connector buyer portal
if (fs.existsSync(CONNECTOR_DIST)) {
  app.get("/connector/*splat", (req, res) => {
    res.sendFile(path.join(CONNECTOR_DIST, "index.html"));
  });
}

app.use((err, req, res, next) => {
  console.error(err.stack);
  res.status(500).json({ error: err.message || "Internal server error" });
});

ensureSchema()
  .then(() => {
    app.listen(PORT, () => {
      console.log(`GC Luxury server running at http://localhost:${PORT}`);
    });
  })
  .catch((err) => {
    console.error("Failed to initialize database schema:", err);
    process.exit(1);
  });
