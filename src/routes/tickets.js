import express from 'express';
import pool from '../db/index.js';
import { requireAuth, requireRole } from '../middleware/auth.js';

const router = express.Router();
router.use(requireAuth);

router.get('/', async (req, res) => {
  try {
    const isAdmin = ['owner', 'admin', 'manager'].includes(req.user.role);
    const params = [req.user.company_id];
    let where = 't.company_id = $1';

    if (!isAdmin) {
      params.push(req.user.id);
      where += ` AND t.assigned_to = $${params.length}`;
    }

    const result = await pool.query(
      `SELECT t.*,
              e.address AS elevator_address,
              e.client_phone AS elevator_phone,
              u.name AS assigned_name,
              u.role AS assigned_role
       FROM maintenance_tickets t
       LEFT JOIN elevators e ON e.id = t.elevator_id
       LEFT JOIN users u ON u.id = t.assigned_to
       WHERE ${where}
       ORDER BY t.id DESC`,
      params
    );
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/', async (req, res) => {
  try {
    const { elevator_id, title, description, priority, assigned_to } = req.body;
    const result = await pool.query(
      `INSERT INTO maintenance_tickets
         (elevator_id, title, description, priority, status, created_by, assigned_to, company_id)
       VALUES ($1, $2, $3, $4, 'open', $5, $6, $7)
       RETURNING *`,
      [
        elevator_id || null,
        title,
        description || '',
        priority || 'normal',
        req.user.id,
        assigned_to || null,
        req.user.company_id
      ]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.patch('/:id', async (req, res) => {
  try {
    const { status, resolution_note, assigned_to } = req.body;
    const result = await pool.query(
      `UPDATE maintenance_tickets
       SET status = COALESCE($1, status),
           resolution_note = COALESCE($2, resolution_note),
           assigned_to = COALESCE($3, assigned_to),
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $4 AND company_id = $5
       RETURNING *`,
      [status || null, resolution_note ?? null, assigned_to || null, req.params.id, req.user.company_id]
    );
    if (!result.rows[0]) {
      return res.status(404).json({ error: 'البلاغ غير موجود' });
    }
    res.json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/:id', requireRole('owner', 'admin', 'manager'), async (req, res) => {
  try {
    const result = await pool.query(
      'DELETE FROM maintenance_tickets WHERE id = $1 AND company_id = $2 RETURNING id',
      [req.params.id, req.user.company_id]
    );
    if (!result.rows[0]) {
      return res.status(404).json({ error: 'البلاغ غير موجود' });
    }
    res.json({ deleted: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
