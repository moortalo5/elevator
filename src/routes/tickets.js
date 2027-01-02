import express from 'express';
import pool from '../db/index.js';
import { requireAuth, requireRole } from '../middleware/auth.js';

const router = express.Router();

// Daily summary report for owner/manager (WhatsApp / Print)
router.get('/daily-report', requireAuth, requireRole('owner', 'admin', 'manager'), async (req, res) => {
  try {
    const maintStats = await pool.query(
      `SELECT
         COUNT(*)::int AS total,
         COUNT(*) FILTER (WHERE maintenance_status = 'done')::int AS done,
         COUNT(*) FILTER (WHERE COALESCE(maintenance_status, 'pending') <> 'done')::int AS pending,
         COUNT(*) FILTER (WHERE maintenance_date = CURRENT_DATE AND COALESCE(maintenance_status, 'pending') <> 'done')::int AS due_today
       FROM elevators
       WHERE company_id = $1`,
      [req.user.company_id]
    );

    const doneTodayList = await pool.query(
      `SELECT e.address, e.client_phone, e.last_maintenance_at
       FROM elevators e
       WHERE e.company_id = $1
         AND e.maintenance_status = 'done'
         AND e.last_maintenance_at::date = CURRENT_DATE
       ORDER BY e.last_maintenance_at DESC`,
      [req.user.company_id]
    );

    const dueTodayList = await pool.query(
      `SELECT e.address, e.client_phone
       FROM elevators e
       WHERE e.company_id = $1
         AND e.maintenance_date = CURRENT_DATE
         AND COALESCE(e.maintenance_status, 'pending') <> 'done'
       ORDER BY e.id DESC`,
      [req.user.company_id]
    );

    const ticketStats = await pool.query(
      `SELECT
         COUNT(*) FILTER (WHERE status = 'open')::int AS open_count,
         COUNT(*) FILTER (WHERE status = 'in_progress')::int AS in_progress_count,
         COUNT(*) FILTER (WHERE status IN ('resolved', 'closed') AND COALESCE(updated_at, created_at)::date = CURRENT_DATE)::int AS resolved_today,
         COUNT(*) FILTER (WHERE created_at::date = CURRENT_DATE)::int AS created_today
       FROM maintenance_tickets
       WHERE company_id = $1`,
      [req.user.company_id]
    );

    const todayTickets = await pool.query(
      `SELECT t.title, t.status, t.priority, t.resolution_note, u.name AS assigned_name, e.address AS elevator_address
       FROM maintenance_tickets t
       LEFT JOIN users u ON u.id = t.assigned_to
       LEFT JOIN elevators e ON e.id = t.elevator_id
       WHERE t.company_id = $1
         AND (t.created_at::date = CURRENT_DATE OR COALESCE(t.updated_at, t.created_at)::date = CURRENT_DATE)
       ORDER BY t.id DESC`,
      [req.user.company_id]
    );

    res.json({
      date: new Date().toISOString().slice(0, 10),
      maintenance: maintStats.rows[0],
      done_today_list: doneTodayList.rows,
      due_today_list: dueTodayList.rows,
      tickets: ticketStats.rows[0],
      today_tickets: todayTickets.rows
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// List tickets (managers see all; engineers/technicians see assigned only)
router.get('/', requireAuth, async (req, res) => {
  try {
    const isMgr = ['owner', 'admin', 'manager'].includes(req.user.role);
    const params = [req.user.company_id];
    let filterSql = '';

    if (!isMgr) {
      filterSql = 'AND t.assigned_to = $2';
      params.push(req.user.id);
    }

    const result = await pool.query(
      `SELECT t.*,
              e.address AS elevator_address,
              e.client_phone AS elevator_phone,
              u.name AS assigned_name
       FROM maintenance_tickets t
       LEFT JOIN elevators e ON e.id = t.elevator_id
       LEFT JOIN users u ON u.id = t.assigned_to
       WHERE t.company_id = $1 ${filterSql}
       ORDER BY t.id DESC`,
      params
    );
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Create ticket
router.post('/', requireAuth, async (req, res) => {
  const { elevator_id, title, description, priority = 'normal', assigned_to } = req.body;
  if (!title || !title.trim()) {
    return res.status(400).json({ error: 'عنوان العطل مطلوب' });
  }
  const isMgr = ['owner', 'admin', 'manager'].includes(req.user.role);
  try {
    const result = await pool.query(
      `INSERT INTO maintenance_tickets (
         elevator_id, title, description, priority, status, created_by, assigned_to, source_type, company_id
       )
       VALUES ($1, $2, $3, $4, 'open', $5, $6, 'ticket', $7)
       RETURNING *`,
      [
        elevator_id || null,
        title.trim(),
        description || null,
        priority,
        req.user.id,
        isMgr ? (assigned_to || null) : req.user.id,
        req.user.company_id
      ]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Update ticket status / note / assignee
router.patch('/:id', requireAuth, async (req, res) => {
  const { status, resolution_note, assigned_to } = req.body;
  const isMgr = ['owner', 'admin', 'manager'].includes(req.user.role);
  try {
    const result = await pool.query(
      `UPDATE maintenance_tickets
       SET status = COALESCE($1, status),
           resolution_note = COALESCE($2, resolution_note),
           assigned_to = CASE WHEN $3 THEN COALESCE($4, assigned_to) ELSE assigned_to END,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $5 AND company_id = $6
       RETURNING *`,
      [
        status || null,
        resolution_note !== undefined ? resolution_note : null,
        isMgr,
        assigned_to || null,
        req.params.id,
        req.user.company_id
      ]
    );
    if (!result.rows.length) return res.status(404).json({ error: 'العطل غير موجود' });
    res.json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Delete ticket
router.delete('/:id', requireAuth, requireRole('owner', 'admin', 'manager'), async (req, res) => {
  try {
    const result = await pool.query(
      'DELETE FROM maintenance_tickets WHERE id = $1 AND company_id = $2 RETURNING id',
      [req.params.id, req.user.company_id]
    );
    if (!result.rows.length) return res.status(404).json({ error: 'العطل غير موجود' });
    res.json({ deleted: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
