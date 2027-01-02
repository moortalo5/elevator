import express from 'express';
import pool from '../db/index.js';
import { requireAuth, requireRole } from '../middleware/auth.js';

const router = express.Router();

// List sites (accessible to owner, admin, manager, mechanical_eng, electrical_eng)
router.get(
  '/',
  requireAuth,
  requireRole('owner', 'admin', 'manager', 'mechanical_eng', 'electrical_eng'),
  async (req, res) => {
    try {
      const result = await pool.query(
        `SELECT s.*, c.name AS customer_name, u.name AS assigned_name
         FROM sites s
         LEFT JOIN customers c ON c.id = s.customer_id
         LEFT JOIN users u ON u.id = s.assigned_to
         WHERE s.company_id = $1
         ORDER BY s.id DESC`,
        [req.user.company_id]
      );
      res.json(result.rows);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  }
);

// Create site (new / followup)
router.post('/', requireAuth, requireRole('owner', 'admin', 'manager'), async (req, res) => {
  const {
    customer_id,
    name,
    address,
    site_type = 'new',
    stage,
    floors_count,
    contact_phone,
    notes,
    assigned_to
  } = req.body;

  if (!name || !name.trim()) {
    return res.status(400).json({ error: 'اسم الموقع مطلوب' });
  }

  try {
    const result = await pool.query(
      `INSERT INTO sites (
         customer_id, name, address, site_type, stage, floors_count,
         contact_phone, notes, assigned_to, company_id
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING *`,
      [
        customer_id || null,
        name.trim(),
        address || null,
        site_type === 'followup' ? 'followup' : 'new',
        stage || null,
        floors_count ? Number(floors_count) : null,
        contact_phone || null,
        notes || null,
        assigned_to || null,
        req.user.company_id
      ]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Update site details / followup stage
router.patch(
  '/:id',
  requireAuth,
  requireRole('owner', 'admin', 'manager', 'mechanical_eng', 'electrical_eng'),
  async (req, res) => {
    const { site_type, stage, floors_count, contact_phone, notes, address, assigned_to } = req.body;
    try {
      const result = await pool.query(
        `UPDATE sites
         SET site_type = COALESCE($1, site_type),
             stage = COALESCE($2, stage),
             floors_count = COALESCE($3, floors_count),
             contact_phone = COALESCE($4, contact_phone),
             notes = COALESCE($5, notes),
             address = COALESCE($6, address),
             assigned_to = COALESCE($7, assigned_to)
         WHERE id = $8 AND company_id = $9
         RETURNING *`,
        [
          site_type || null,
          stage !== undefined ? stage : null,
          floors_count !== undefined ? (floors_count ? Number(floors_count) : null) : null,
          contact_phone !== undefined ? contact_phone : null,
          notes !== undefined ? notes : null,
          address !== undefined ? address : null,
          assigned_to !== undefined ? (assigned_to || null) : null,
          req.params.id,
          req.user.company_id
        ]
      );
      if (!result.rows.length) return res.status(404).json({ error: 'الموقع غير موجود' });
      res.json(result.rows[0]);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  }
);

// Delete site with detach / cascade support
router.delete('/:id', requireAuth, requireRole('owner', 'admin', 'manager'), async (req, res) => {
  const mode = req.query.mode;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const check = await client.query(
      'SELECT id FROM sites WHERE id = $1 AND company_id = $2',
      [req.params.id, req.user.company_id]
    );
    if (!check.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'الموقع غير موجود' });
    }

    const linkedElevs = await client.query(
      'SELECT COUNT(*)::int AS cnt FROM elevators WHERE site_id = $1 AND company_id = $2',
      [req.params.id, req.user.company_id]
    );

    if (linkedElevs.rows[0].cnt > 0 && !mode) {
      await client.query('ROLLBACK');
      return res.status(409).json({
        error: `لا يمكن حذف الموقع لأن لديه (${linkedElevs.rows[0].cnt}) مصاعد مسجلة. اختار طريقة الحذف:`
      });
    }

    if (mode === 'detach') {
      await client.query(
        'UPDATE elevators SET site_id = NULL WHERE site_id = $1 AND company_id = $2',
        [req.params.id, req.user.company_id]
      );
    } else if (mode === 'cascade') {
      await client.query(
        `UPDATE maintenance_tickets SET elevator_id = NULL
         WHERE elevator_id IN (SELECT id FROM elevators WHERE site_id = $1 AND company_id = $2)
           AND company_id = $2`,
        [req.params.id, req.user.company_id]
      );
      await client.query(
        `DELETE FROM elevator_tasks
         WHERE elevator_id IN (SELECT id FROM elevators WHERE site_id = $1 AND company_id = $2)
           AND company_id = $2`,
        [req.params.id, req.user.company_id]
      );
      await client.query(
        'DELETE FROM elevators WHERE site_id = $1 AND company_id = $2',
        [req.params.id, req.user.company_id]
      );
    }

    await client.query('DELETE FROM sites WHERE id = $1 AND company_id = $2', [req.params.id, req.user.company_id]);
    await client.query('COMMIT');
    res.json({ deleted: true });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

export default router;
