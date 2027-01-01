import express from 'express';
import pool from '../db/index.js';
import { requireAuth, requireRole } from '../middleware/auth.js';

const router = express.Router();
router.use(requireAuth);

router.get('/', async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT * FROM customers WHERE company_id = $1 ORDER BY id DESC',
      [req.user.company_id]
    );
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/', async (req, res) => {
  try {
    const { name, phone, email } = req.body;
    const result = await pool.query(
      'INSERT INTO customers (name, phone, email, company_id) VALUES ($1, $2, $3, $4) RETURNING *',
      [name, phone, email, req.user.company_id]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/:id', requireRole('owner', 'admin', 'manager'), async (req, res) => {
  const mode = req.query.mode; // 'detach' | 'cascade' | undefined
  const customerId = req.params.id;
  const companyId = req.user.company_id;

  if (!mode) {
    try {
      const result = await pool.query(
        'DELETE FROM customers WHERE id = $1 AND company_id = $2 RETURNING id',
        [customerId, companyId]
      );
      if (!result.rows[0]) {
        return res.status(404).json({ error: 'العميل غير موجود' });
      }
      return res.json({ deleted: true });
    } catch (err) {
      if (err.code === '23503') {
        const sitesRes = await pool.query(
          'SELECT COUNT(*)::int AS c FROM sites WHERE customer_id = $1 AND company_id = $2',
          [customerId, companyId]
        );
        return res.status(409).json({
          has_related: true,
          sites_count: sitesRes.rows[0]?.c || 0,
          error: 'هذا العميل مرتبط بمواقع أو مصاعد'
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
        'UPDATE sites SET customer_id = NULL WHERE customer_id = $1 AND company_id = $2',
        [customerId, companyId]
      );
    } else if (mode === 'cascade') {
      await client.query(
        `DELETE FROM ticket_parts WHERE ticket_id IN (
           SELECT t.id FROM maintenance_tickets t
           JOIN elevators e ON e.id = t.elevator_id
           JOIN sites s ON s.id = e.site_id
           WHERE s.customer_id = $1 AND s.company_id = $2
         )`,
        [customerId, companyId]
      );
      await client.query(
        `DELETE FROM maintenance_tickets WHERE elevator_id IN (
           SELECT e.id FROM elevators e
           JOIN sites s ON s.id = e.site_id
           WHERE s.customer_id = $1 AND s.company_id = $2
         )`,
        [customerId, companyId]
      );
      await client.query(
        `DELETE FROM elevator_tasks WHERE elevator_id IN (
           SELECT e.id FROM elevators e
           JOIN sites s ON s.id = e.site_id
           WHERE s.customer_id = $1 AND s.company_id = $2
         )`,
        [customerId, companyId]
      );
      await client.query(
        `DELETE FROM elevators WHERE site_id IN (
           SELECT id FROM sites WHERE customer_id = $1 AND company_id = $2
         )`,
        [customerId, companyId]
      );
      await client.query(
        'DELETE FROM sites WHERE customer_id = $1 AND company_id = $2',
        [customerId, companyId]
      );
    } else {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'خيار غير صحيح' });
    }

    const del = await client.query(
      'DELETE FROM customers WHERE id = $1 AND company_id = $2 RETURNING id',
      [customerId, companyId]
    );
    if (!del.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'العميل غير موجود' });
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
