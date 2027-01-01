import express from 'express';
import pool from '../db/index.js';
import { requireAuth, requireRole } from '../middleware/auth.js';

const router = express.Router();
router.use(requireAuth);

router.get('/', async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT * FROM sites WHERE company_id = $1 ORDER BY id DESC',
      [req.user.company_id]
    );
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/', async (req, res) => {
  try {
    const { customer_id, name, address } = req.body;
    const result = await pool.query(
      'INSERT INTO sites (customer_id, name, address, company_id) VALUES ($1, $2, $3, $4) RETURNING *',
      [customer_id, name, address, req.user.company_id]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/:id', requireRole('owner', 'admin', 'manager'), async (req, res) => {
  const mode = req.query.mode; // 'detach' | 'cascade' | undefined
  const siteId = req.params.id;
  const companyId = req.user.company_id;

  if (!mode) {
    try {
      const result = await pool.query(
        'DELETE FROM sites WHERE id = $1 AND company_id = $2 RETURNING id',
        [siteId, companyId]
      );
      if (!result.rows[0]) {
        return res.status(404).json({ error: 'الموقع غير موجود' });
      }
      return res.json({ deleted: true });
    } catch (err) {
      if (err.code === '23503') {
        const elRes = await pool.query(
          'SELECT COUNT(*)::int AS c FROM elevators WHERE site_id = $1 AND company_id = $2',
          [siteId, companyId]
        );
        return res.status(409).json({
          has_related: true,
          related_count: elRes.rows[0]?.c || 0,
          error: 'هذا الموقع مرتبط بمصاعد مسجّلة'
        });
      }
      return res.status(500).json({ error: err.message });
    }
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    if (mode === 'detach') {
      await client.query(
        'UPDATE elevators SET site_id = NULL WHERE site_id = $1 AND company_id = $2',
        [siteId, companyId]
      );
    } else if (mode === 'cascade') {
      await client.query(
        `DELETE FROM ticket_parts WHERE ticket_id IN (
           SELECT t.id FROM maintenance_tickets t
           JOIN elevators e ON e.id = t.elevator_id
           WHERE e.site_id = $1 AND e.company_id = $2
         )`,
        [siteId, companyId]
      );
      await client.query(
        `DELETE FROM maintenance_tickets WHERE elevator_id IN (
           SELECT id FROM elevators WHERE site_id = $1 AND company_id = $2
         )`,
        [siteId, companyId]
      );
      await client.query(
        `DELETE FROM elevator_tasks WHERE elevator_id IN (
           SELECT id FROM elevators WHERE site_id = $1 AND company_id = $2
         )`,
        [siteId, companyId]
      );
      await client.query(
        'DELETE FROM elevators WHERE site_id = $1 AND company_id = $2',
        [siteId, companyId]
      );
    } else {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'خيار غير صحيح' });
    }

    const del = await client.query(
      'DELETE FROM sites WHERE id = $1 AND company_id = $2 RETURNING id',
      [siteId, companyId]
    );
    if (!del.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'الموقع غير موجود' });
    }
    await client.query('COMMIT');
    res.json({ deleted: true, mode });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

export default router;
