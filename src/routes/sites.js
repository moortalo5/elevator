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
  try {
    const result = await pool.query(
      'DELETE FROM sites WHERE id = $1 AND company_id = $2 RETURNING id',
      [req.params.id, req.user.company_id]
    );
    if (!result.rows[0]) {
      return res.status(404).json({ error: 'الموقع غير موجود' });
    }
    res.json({ deleted: true });
  } catch (err) {
    if (err.code === '23503') {
      return res.status(409).json({ error: 'لا يمكن حذف الموقع لأن لديه مصاعد مسجّلة' });
    }
    res.status(500).json({ error: err.message });
  }
});

export default router;
