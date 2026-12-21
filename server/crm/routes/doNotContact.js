const express = require("express");
const { query, pool } = require("../../db");
const { addAndRemove } = require("../../doNotContact");

// Do-not-contact list (CRM admin key). Phone numbers only travel in request
// bodies and responses, never in URLs or logs.
const router = express.Router();

router.get("/", async (req, res) => {
  try {
    const result = await query(`
      SELECT id, phone, name, reason, source, saved_details, created_at
      FROM do_not_contact_numbers
      ORDER BY created_at DESC, id DESC
    `);
    res.json({ numbers: result.rows });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.post("/", async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await addAndRemove(client, {
      phone: req.body.phone, name: req.body.name, reason: req.body.reason,
      source: req.body.source || "Added by hand",
    });
    await client.query("COMMIT");
    res.status(201).json(result);
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    res.status(error.status || 500).json({ error: error.message });
  } finally {
    client.release();
  }
});

// Taking a number off the list doesn't bring back the removed Working List rows.
router.delete("/:id", async (req, res) => {
  try {
    const result = await query("DELETE FROM do_not_contact_numbers WHERE id = $1", [req.params.id]);
    if (!result.rowCount) return res.status(404).json({ error: "Not found" });
    res.status(204).end();
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

module.exports = router;
