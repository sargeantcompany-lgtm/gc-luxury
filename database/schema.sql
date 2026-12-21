-- ============================================
-- Outreach HQ CRM - PostgreSQL Schema
-- ============================================

CREATE TABLE IF NOT EXISTS brands (
    id SERIAL PRIMARY KEY,
    name VARCHAR(100) NOT NULL UNIQUE,
    color VARCHAR(7) DEFAULT '#2563eb',
    logo_url TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS contacts (
    id SERIAL PRIMARY KEY,
    brand_id INTEGER REFERENCES brands(id) ON DELETE SET NULL,
    first_name VARCHAR(100) DEFAULT '',
    last_name VARCHAR(100) DEFAULT '',
    email VARCHAR(255),
    phone VARCHAR(50),
    address TEXT,
    city VARCHAR(100),
    state VARCHAR(100),
    zip VARCHAR(20),
    pipeline_stage VARCHAR(50) DEFAULT 'New',
    source VARCHAR(100),
    do_not_contact BOOLEAN DEFAULT FALSE,
    dnc_reason TEXT,
    custom_fields JSONB DEFAULT '{}',
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS contact_notes (
    id SERIAL PRIMARY KEY,
    contact_id INTEGER REFERENCES contacts(id) ON DELETE CASCADE,
    note TEXT NOT NULL,
    created_by VARCHAR(100) DEFAULT 'Admin',
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS templates (
    id SERIAL PRIMARY KEY,
    brand_id INTEGER REFERENCES brands(id) ON DELETE SET NULL,
    name VARCHAR(200) NOT NULL,
    type VARCHAR(10) NOT NULL CHECK (type IN ('email', 'sms')),
    subject VARCHAR(500),
    body TEXT NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS campaigns (
    id SERIAL PRIMARY KEY,
    brand_id INTEGER REFERENCES brands(id) ON DELETE SET NULL,
    name VARCHAR(200) NOT NULL,
    type VARCHAR(10) NOT NULL CHECK (type IN ('email', 'sms')),
    subject VARCHAR(500),
    body TEXT NOT NULL,
    status VARCHAR(20) DEFAULT 'draft',
    total_recipients INTEGER DEFAULT 0,
    sent_count INTEGER DEFAULT 0,
    failed_count INTEGER DEFAULT 0,
    filters JSONB DEFAULT '{}',
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    sent_at TIMESTAMP WITH TIME ZONE
);

CREATE TABLE IF NOT EXISTS campaign_contacts (
    id SERIAL PRIMARY KEY,
    campaign_id INTEGER REFERENCES campaigns(id) ON DELETE CASCADE,
    contact_id INTEGER REFERENCES contacts(id) ON DELETE CASCADE,
    status VARCHAR(20) DEFAULT 'pending',
    sent_at TIMESTAMP WITH TIME ZONE,
    error_message TEXT,
    UNIQUE(campaign_id, contact_id)
);

CREATE TABLE IF NOT EXISTS activity_log (
    id SERIAL PRIMARY KEY,
    contact_id INTEGER REFERENCES contacts(id) ON DELETE SET NULL,
    campaign_id INTEGER REFERENCES campaigns(id) ON DELETE SET NULL,
    brand_id INTEGER REFERENCES brands(id) ON DELETE SET NULL,
    type VARCHAR(50) NOT NULL,
    description TEXT NOT NULL,
    metadata JSONB DEFAULT '{}',
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS smtp_settings (
    id SERIAL PRIMARY KEY,
    brand_id INTEGER REFERENCES brands(id) ON DELETE CASCADE UNIQUE,
    host VARCHAR(255) NOT NULL,
    port INTEGER DEFAULT 587,
    secure BOOLEAN DEFAULT FALSE,
    username VARCHAR(255) NOT NULL,
    password_encrypted VARCHAR(500) NOT NULL,
    from_name VARCHAR(200),
    from_email VARCHAR(255) NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Performance indexes
CREATE INDEX IF NOT EXISTS idx_contacts_brand ON contacts(brand_id);
CREATE INDEX IF NOT EXISTS idx_contacts_stage ON contacts(pipeline_stage);
CREATE INDEX IF NOT EXISTS idx_contacts_email ON contacts(email);
CREATE INDEX IF NOT EXISTS idx_contacts_dnc ON contacts(do_not_contact);
CREATE INDEX IF NOT EXISTS idx_activity_contact ON activity_log(contact_id);
CREATE INDEX IF NOT EXISTS idx_activity_created ON activity_log(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_campaigns_brand ON campaigns(brand_id);
CREATE INDEX IF NOT EXISTS idx_campaign_contacts_campaign ON campaign_contacts(campaign_id);

-- Default brands
INSERT INTO brands (name, color) VALUES ('GC Luxury', '#c9a24b') ON CONFLICT (name) DO NOTHING;
-- The CRM is GC Luxury only (2026-10): the old 'Real Estate' and 'Houzeey'
-- brands are no longer seeded, and the default-template seed was removed - it
-- had no unique key, so it re-inserted 6 templates on every boot.

-- ============================================
-- The Connector - buyer portal
-- ============================================

CREATE TABLE IF NOT EXISTS buyers (
    id SERIAL PRIMARY KEY,
    name VARCHAR(200) NOT NULL,
    phone VARCHAR(50),
    email VARCHAR(255) NOT NULL UNIQUE,
    password_hash TEXT,
    joined_via VARCHAR(100),
    joined_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

ALTER TABLE buyers ADD COLUMN IF NOT EXISTS password_hash TEXT;

CREATE TABLE IF NOT EXISTS buyer_sessions (
    id SERIAL PRIMARY KEY,
    buyer_id INTEGER NOT NULL REFERENCES buyers(id) ON DELETE CASCADE,
    token VARCHAR(128) NOT NULL UNIQUE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    expires_at TIMESTAMP WITH TIME ZONE NOT NULL
);

CREATE TABLE IF NOT EXISTS buyer_briefs (
    id SERIAL PRIMARY KEY,
    buyer_id INTEGER NOT NULL REFERENCES buyers(id) ON DELETE CASCADE UNIQUE,
    property_type VARCHAR(100),
    price_min BIGINT,
    price_max BIGINT,
    areas TEXT,
    must_haves TEXT,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS listings (
    id SERIAL PRIMARY KEY,
    type VARCHAR(20) NOT NULL CHECK (type IN ('off_market', 'connector_match')),
    source_url TEXT,
    address VARCHAR(500) NOT NULL,
    price_guide VARCHAR(100),
    description TEXT,
    photos JSONB DEFAULT '[]',
    added_by_admin VARCHAR(200),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Top Five is per-buyer: each buyer has their own curated set of up to 5.
CREATE TABLE IF NOT EXISTS top_five (
    id SERIAL PRIMARY KEY,
    buyer_id INTEGER NOT NULL REFERENCES buyers(id) ON DELETE CASCADE,
    listing_id INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
    pinned_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    pinned_by VARCHAR(200),
    UNIQUE(buyer_id, listing_id)
);

-- Migration: top_five used to be global (one shared list); make it per-buyer.
ALTER TABLE top_five ADD COLUMN IF NOT EXISTS buyer_id INTEGER REFERENCES buyers(id) ON DELETE CASCADE;
ALTER TABLE top_five DROP CONSTRAINT IF EXISTS top_five_listing_id_key;
ALTER TABLE top_five DROP CONSTRAINT IF EXISTS top_five_buyer_listing_unique;
ALTER TABLE top_five ADD CONSTRAINT top_five_buyer_listing_unique UNIQUE (buyer_id, listing_id);

CREATE TABLE IF NOT EXISTS saved_listings (
    id SERIAL PRIMARY KEY,
    buyer_id INTEGER NOT NULL REFERENCES buyers(id) ON DELETE CASCADE,
    listing_id INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
    saved_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    UNIQUE(buyer_id, listing_id)
);

CREATE TABLE IF NOT EXISTS connector_matches (
    id SERIAL PRIMARY KEY,
    listing_id INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
    buyer_id INTEGER NOT NULL REFERENCES buyers(id) ON DELETE CASCADE,
    note TEXT,
    assigned_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS valuation_requests (
    id SERIAL PRIMARY KEY,
    buyer_id INTEGER NOT NULL REFERENCES buyers(id) ON DELETE CASCADE,
    listing_id INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
    status VARCHAR(20) NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'fulfilled')),
    report_url TEXT,
    requested_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    fulfilled_at TIMESTAMP WITH TIME ZONE
);

CREATE TABLE IF NOT EXISTS agent_contacts (
    id SERIAL PRIMARY KEY,
    name VARCHAR(200) NOT NULL,
    agency VARCHAR(200),
    phone VARCHAR(50),
    email VARCHAR(255)
);

CREATE INDEX IF NOT EXISTS idx_buyer_sessions_token ON buyer_sessions(token);
CREATE INDEX IF NOT EXISTS idx_buyer_sessions_buyer ON buyer_sessions(buyer_id);
CREATE INDEX IF NOT EXISTS idx_listings_type ON listings(type);
CREATE INDEX IF NOT EXISTS idx_saved_listings_buyer ON saved_listings(buyer_id);
CREATE INDEX IF NOT EXISTS idx_connector_matches_buyer ON connector_matches(buyer_id);
CREATE INDEX IF NOT EXISTS idx_top_five_buyer ON top_five(buyer_id);
CREATE INDEX IF NOT EXISTS idx_valuation_requests_status ON valuation_requests(status);

-- ============================================
-- GC Luxury public listings page (client/listings.html)
-- Separate from the `listings` table above, which belongs to The Connector's
-- buyer-matching system - this one is admin-managed content for the public
-- marketing site, not tied to buyers.
-- ============================================
CREATE TABLE IF NOT EXISTS gc_listings (
    id SERIAL PRIMARY KEY,
    title VARCHAR(300) NOT NULL,
    suburb VARCHAR(150),
    price_guide VARCHAR(100),
    description TEXT,
    photos JSONB DEFAULT '[]',
    status VARCHAR(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'under_offer', 'sold', 'archived')),
    display_order INTEGER DEFAULT 0,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_gc_listings_status ON gc_listings(status);

-- Migration: optional video for a listing - paste a YouTube/Vimeo link or a
-- direct video file URL (no upload UI, hosted elsewhere).
ALTER TABLE gc_listings ADD COLUMN IF NOT EXISTS video_url TEXT;

-- ============================================
-- GC Luxury blog / journal (client/blog.html, client/post.html)
-- Admin-managed from the CRM. Only 'published' posts are publicly readable.
-- ============================================
CREATE TABLE IF NOT EXISTS gc_blog_posts (
    id SERIAL PRIMARY KEY,
    title VARCHAR(300) NOT NULL,
    slug VARCHAR(300) NOT NULL UNIQUE,
    excerpt TEXT,
    cover_image TEXT,
    body TEXT,
    status VARCHAR(20) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
    published_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_gc_blog_posts_status ON gc_blog_posts(status, published_at DESC);

-- Migration: listings are either normal on-market listings or off-market
-- properties - both public, shown in separate sections on the site.
ALTER TABLE gc_listings ADD COLUMN IF NOT EXISTS listing_type VARCHAR(20) NOT NULL DEFAULT 'listing';

-- ============================================
-- Property Listing & Sales Checklist, one row per property listed.
-- Shared by the CRM (Listing Checklists page) and /adam/admin (Listings tab);
-- the checklist itself is defined in server/listingChecklists.js. `items` maps
-- an item key to { done, note, doneAt }.
-- ============================================
CREATE TABLE IF NOT EXISTS listing_checklists (
    id SERIAL PRIMARY KEY,
    address VARCHAR(200) NOT NULL,
    seller VARCHAR(200),
    items JSONB NOT NULL DEFAULT '{}',
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- ============================================
-- CRM contacts: buyer / seller tagging + buyer brief
-- ============================================
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS is_buyer BOOLEAN DEFAULT FALSE;
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS is_seller BOOLEAN DEFAULT FALSE;
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS price_min BIGINT;
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS price_max BIGINT;
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS buyer_locations TEXT;
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS buyer_notes TEXT;

-- ============================================
-- CRM is GC Luxury only: fold the old brands into it
-- ============================================
UPDATE contacts SET brand_id = (SELECT id FROM brands WHERE name = 'GC Luxury')
  WHERE brand_id IS NULL OR brand_id IN (SELECT id FROM brands WHERE name IN ('Real Estate', 'Houzeey'));
DELETE FROM templates WHERE brand_id IN (SELECT id FROM brands WHERE name IN ('Real Estate', 'Houzeey'));
DELETE FROM brands WHERE name IN ('Real Estate', 'Houzeey');

-- ============================================
-- GC Luxury Working List
-- Separate outreach contacts, today's SMS text, and send history.
-- ============================================
CREATE TABLE IF NOT EXISTS working_list_people (
    id SERIAL PRIMARY KEY,
    name VARCHAR(200) NOT NULL,
    phone VARCHAR(50) NOT NULL,
    email VARCHAR(255),
    details TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

ALTER TABLE working_list_people ADD COLUMN IF NOT EXISTS email VARCHAR(255);
ALTER TABLE working_list_people ADD COLUMN IF NOT EXISTS details TEXT DEFAULT '';
ALTER TABLE working_list_people ADD COLUMN IF NOT EXISTS suburb VARCHAR(120);
ALTER TABLE working_list_people ADD COLUMN IF NOT EXISTS address TEXT NOT NULL DEFAULT '';
ALTER TABLE working_list_people ADD COLUMN IF NOT EXISTS list_name VARCHAR(120) NOT NULL DEFAULT 'Owners & Mobiles';
DROP INDEX IF EXISTS idx_working_list_person_name_phone;
DROP INDEX IF EXISTS idx_working_list_person_name_phone_address;
CREATE UNIQUE INDEX IF NOT EXISTS idx_working_list_person_identity
    ON working_list_people(name, phone, address, list_name);
CREATE INDEX IF NOT EXISTS idx_working_list_person_suburb
    ON working_list_people(suburb);
CREATE INDEX IF NOT EXISTS idx_working_list_person_list_suburb
    ON working_list_people(list_name, suburb);

CREATE TABLE IF NOT EXISTS working_list_templates (
    id SERIAL PRIMARY KEY,
    send_date DATE NOT NULL UNIQUE,
    message TEXT NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS working_list_private_pages (
    page_key VARCHAR(100) PRIMARY KEY,
    token VARCHAR(64) NOT NULL UNIQUE,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS working_list_send_log (
    id SERIAL PRIMARY KEY,
    person_id INTEGER NOT NULL REFERENCES working_list_people(id) ON DELETE CASCADE,
    phone VARCHAR(50) NOT NULL,
    message TEXT NOT NULL,
    sent_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_working_list_send_log_person
    ON working_list_send_log(person_id, sent_at DESC);
CREATE INDEX IF NOT EXISTS idx_working_list_send_log_phone
    ON working_list_send_log(phone, sent_at DESC);

-- Optional YouTube video shown on a GC Luxury blog post (stored as a watch URL)
ALTER TABLE gc_blog_posts ADD COLUMN IF NOT EXISTS youtube_url TEXT;

-- ============================================
-- Deal Maker (/admin/deal-maker)
-- Only the buyers and sellers Adam is working with right now. These tables hold
-- references and deal information only: names and phones are read live from
-- contacts / working_list_people, and properties from the Off-Market files.
-- Additive only. To undo: database/rollback-deal-maker.sql
-- ============================================
CREATE TABLE IF NOT EXISTS deal_people (
    id SERIAL PRIMARY KEY,
    contact_source VARCHAR(20) NOT NULL CHECK (contact_source IN ('contact', 'working_list')),
    contact_ref VARCHAR(64) NOT NULL,
    role VARCHAR(10) NOT NULL CHECK (role IN ('buyer', 'seller')),
    budget_min BIGINT,
    budget_max BIGINT,
    areas TEXT[] NOT NULL DEFAULT '{}',
    beds_min INTEGER,
    listing_ref VARCHAR(200),
    next_action TEXT,
    next_action_at DATE,
    last_contact_at TIMESTAMP WITH TIME ZONE,
    dnc_status VARCHAR(20) NOT NULL DEFAULT 'unknown' CHECK (dnc_status IN ('unknown', 'clear', 'do_not_contact')),
    status VARCHAR(10) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'removed')),
    removed_reason VARCHAR(20),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_deal_people_active
    ON deal_people(contact_source, contact_ref, role) WHERE status = 'active';

CREATE TABLE IF NOT EXISTS deal_matches (
    id SERIAL PRIMARY KEY,
    buyer_id INTEGER NOT NULL REFERENCES deal_people(id) ON DELETE CASCADE,
    listing_ref VARCHAR(200) NOT NULL,
    step VARCHAR(12) NOT NULL DEFAULT 'linked'
        CHECK (step IN ('linked', 'sent', 'interested', 'inspecting', 'offer', 'done', 'passed')),
    passed_reason VARCHAR(20),
    sent_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    UNIQUE (buyer_id, listing_ref)
);

CREATE TABLE IF NOT EXISTS deal_activity (
    id SERIAL PRIMARY KEY,
    person_id INTEGER REFERENCES deal_people(id) ON DELETE CASCADE,
    match_id INTEGER REFERENCES deal_matches(id) ON DELETE SET NULL,
    type VARCHAR(30) NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_deal_activity_person ON deal_activity(person_id, created_at DESC);

CREATE TABLE IF NOT EXISTS deal_listing_meta (
    listing_ref VARCHAR(200) PRIMARY KEY,
    authority VARCHAR(20) NOT NULL DEFAULT 'not_confirmed' CHECK (authority IN ('signed', 'other_agent', 'not_confirmed')),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- ============================================
-- Do-not-contact numbers and SMS replies
-- People who said no / STOP. Every upload and add is checked against this list
-- (by mobile, any format), and Deal Maker shows them as do not contact.
-- gc_phone_key matches normalisePhone in server/dealMaker/logic.js.
-- ============================================
CREATE OR REPLACE FUNCTION gc_phone_key(t TEXT) RETURNS TEXT AS $$
  SELECT CASE
    WHEN d ~ '^61[0-9]{9}$' THEN '0' || substring(d FROM 3)
    ELSE d END
  FROM (SELECT regexp_replace(COALESCE(t, ''), '[^0-9]', '', 'g') AS d) AS x
$$ LANGUAGE SQL IMMUTABLE;

CREATE TABLE IF NOT EXISTS do_not_contact_numbers (
    id SERIAL PRIMARY KEY,
    phone_key VARCHAR(20) NOT NULL UNIQUE,
    phone VARCHAR(50) NOT NULL,
    name VARCHAR(200) NOT NULL DEFAULT '',
    reason TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT '',
    saved_details TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sms_replies (
    id SERIAL PRIMARY KEY,
    person_id INTEGER NOT NULL UNIQUE REFERENCES working_list_people(id) ON DELETE CASCADE,
    outcome VARCHAR(10) NOT NULL DEFAULT 'yes' CHECK (outcome IN ('yes')),
    reply TEXT NOT NULL DEFAULT '',
    campaign TEXT NOT NULL DEFAULT '',
    replied_on DATE,
    done BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);
