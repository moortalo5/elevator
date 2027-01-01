import express from 'express';
import pool from '../db/index.js';
import { requireAuth } from '../middleware/auth.js';

const router = express.Router();
router.use(requireAuth);

router.get('/', async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT * FROM elevators WHERE company_id = $1 ORDER BY id DESC',
      [req.user.company_id]
    );
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/', async (req, res) => {
  try {
    const { site_id, serial_number, model, install_date, status } = req.body;
    const result = await pool.query(
      'INSERT INTO elevators (site_id, serial_number, model, install_date, status, company_id) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *',
      [site_id, serial_number, model, install_date, status || 'active', req.user.company_id]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
