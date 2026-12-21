-- Removes Deal Maker's tables and everything in them. Contacts, the Working List
-- and Off-Market are not touched. Also delete the "Deal Maker" block at the end of
-- schema.sql first, or the next server start creates the tables again.
DROP TABLE IF EXISTS deal_activity;
DROP TABLE IF EXISTS deal_matches;
DROP TABLE IF EXISTS deal_listing_meta;
DROP TABLE IF EXISTS deal_people;
