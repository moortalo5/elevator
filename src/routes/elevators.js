import express from 'express';
import pool from '../db/index.js';
import { requireAuth, requireRole } from '../middleware/auth.js';

const router = express.Router();

async function hasFinanceAccess(user) {
  if (['owner', 'admin'].includes(user.role)) return true;
  if (user.role !== 'manager') return false;
  const r = await pool.query('SELECT can_view_finance FROM users WHERE id = $1', [user.id]);
  return Boolean(r.rows[0]?.can_view_finance);
}

// Maintenance summary report (done / pending / due today)
router.get(
  '/summary',
  requireAuth,
  requireRole('owner', 'admin', 'manager', 'maintenance_tech', 'repair_tech'),
  async (req, res) => {
    try {
      const canFinance = await hasFinanceAccess(req.user);
      const r = await pool.query(
        `SELECT
           COUNT(*)::int AS total,
           COUNT(*) FILTER (WHERE maintenance_status = 'done')::int AS done,
           COUNT(*) FILTER (WHERE COALESCE(maintenance_status, 'pending') <> 'done')::int AS pending,
           COUNT(*) FILTER (WHERE maintenance_date = CURRENT_DATE AND COALESCE(maintenance_status, 'pending') <> 'done')::int AS due_today,
           COALESCE(SUM(CASE WHEN payment_status = 'paid' THEN monthly_fee ELSE 0 END), 0)::numeric AS collected_amount,
           COALESCE(SUM(CASE WHEN COALESCE(payment_status, 'unpaid') <> 'paid' THEN monthly_fee ELSE 0 END), 0)::numeric AS unpaid_amount
         FROM elevators
         WHERE company_id = $1`,
        [req.user.company_id]
      );
      const notesRes = await pool.query(
        `SELECT COUNT(*)::int AS open_notes
         FROM maintenance_logs
         WHERE company_id = $1 AND log_type = 'note' AND ticket_id IS NULL`,
        [req.user.company_id]
      );

      const data = {
        total: r.rows[0].total,
        done: r.rows[0].done,
        pending: r.rows[0].pending,
        due_today: r.rows[0].due_today,
        open_notes: notesRes.rows[0].open_notes
      };
      if (canFinance) {
        data.collected_amount = r.rows[0].collected_amount;
        data.unpaid_amount = r.rows[0].unpaid_amount;
      }
      res.json(data);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  }
);

// Manager/owner view of maintenance notes waiting to be forwarded
router.get('/notes', requireAuth, requireRole('owner', 'admin', 'manager'), async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT l.id, l.elevator_id, l.note, l.done_at, l.ticket_id, l.forwarded_to,
              e.address AS elevator_address, e.client_phone,
              u.name AS done_by_name, fu.name AS forwarded_to_name
       FROM maintenance_logs l
       LEFT JOIN elevators e ON e.id = l.elevator_id
       LEFT JOIN users u ON u.id = l.done_by
       LEFT JOIN users fu ON fu.id = l.forwarded_to
       WHERE l.company_id = $1 AND l.log_type = 'note'
       ORDER BY l.id DESC
       LIMIT 50`,
      [req.user.company_id]
    );
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Forward a maintenance note to a specialist as a ticket
router.post('/notes/:noteId/forward', requireAuth, requireRole('owner', 'admin', 'manager'), async (req, res) => {
  const { assigned_to, priority = 'normal' } = req.body;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const noteRes = await client.query(
      `SELECT l.*, e.address AS elevator_address
       FROM maintenance_logs l
       LEFT JOIN elevators e ON e.id = l.elevator_id
       WHERE l.id = $1 AND l.company_id = $2`,
      [req.params.noteId, req.user.company_id]
    );
    if (!noteRes.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'المذكرة غير موجودة' });
    }
    const noteRow = noteRes.rows[0];
    if (noteRow.ticket_id) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'تم تحويل المذكرة بالفعل إلى قسم الأعطال' });
    }

    const title = `مذكرة صيانة: ${noteRow.elevator_address || ('مصعد #' + noteRow.elevator_id)}`;
    const tRes = await client.query(
      `INSERT INTO maintenance_tickets (
         elevator_id, title, description, priority, status,
         created_by, assigned_to, source_type, company_id
       )
       VALUES ($1, $2, $3, $4, 'open', $5, $6, 'maintenance_note', $7)
       RETURNING *`,
      [
        noteRow.elevator_id,
        title,
        noteRow.note || '',
        priority,
        req.user.id,
        assigned_to || null,
        req.user.company_id
      ]
    );

    await client.query(
      `UPDATE maintenance_logs SET forwarded_to = $1, ticket_id = $2 WHERE id = $3`,
      [assigned_to || null, tRes.rows[0].id, noteRow.id]
    );

    await client.query('COMMIT');
    res.status(201).json({ ticket: tRes.rows[0] });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// Start a new monthly maintenance cycle (resets done -> pending)
router.post('/reset-cycle', requireAuth, requireRole('owner', 'admin', 'manager'), async (req, res) => {
  const { reset_payments = false } = req.body || {};
  try {
    const canFinance = await hasFinanceAccess(req.user);
    if (reset_payments && canFinance) {
      await pool.query(
        `UPDATE elevators SET maintenance_status = 'pending', payment_status = 'unpaid' WHERE company_id = $1`,
        [req.user.company_id]
      );
    } else {
      await pool.query(
        `UPDATE elevators SET maintenance_status = 'pending' WHERE company_id = $1`,
        [req.user.company_id]
      );
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// List maintenance records (hides monthly_fee/payment_status if unauthorized)
router.get(
  '/',
  requireAuth,
  requireRole('owner', 'admin', 'manager', 'maintenance_tech', 'repair_tech'),
  async (req, res) => {
    try {
      const canFinance = await hasFinanceAccess(req.user);
      const financeCols = canFinance
        ? `COALESCE(e.monthly_fee, 0)::numeric AS monthly_fee, e.payment_status, e.last_paid_date,`
        : '';

      const result = await pool.query(
        `SELECT e.id, e.site_id, e.customer_id, e.address, e.client_phone, e.serial_number,
                e.maintenance_date, e.status,
                COALESCE(e.maintenance_status, 'pending') AS maintenance_status,
                e.last_maintenance_at,
                ${financeCols}
                s.name AS site_name,
                c.name AS customer_name
         FROM elevators e
         LEFT JOIN sites s ON s.id = e.site_id
         LEFT JOIN customers c ON c.id = e.customer_id
         WHERE e.company_id = $1
         ORDER BY
           (e.maintenance_date = CURRENT_DATE AND COALESCE(e.maintenance_status, 'pending') <> 'done') DESC,
           e.maintenance_date ASC NULLS LAST,
           e.id DESC`,
        [req.user.company_id]
      );
      res.json(result.rows);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  }
);

// Create maintenance record
router.post('/', requireAuth, requireRole('owner', 'admin', 'manager'), async (req, res) => {
  const {
    site_id,
    customer_id,
    address,
    client_phone,
    maintenance_date,
    status = 'active',
    monthly_fee,
    payment_status = 'unpaid'
  } = req.body;

  if (!address || !address.trim()) {
    return res.status(400).json({ error: 'العنوان مطلوب' });
  }

  try {
    const canFinance = await hasFinanceAccess(req.user);
    const fee = canFinance ? Number(monthly_fee || 0) : 0;
    const payStatus = canFinance && payment_status === 'paid' ? 'paid' : 'unpaid';

    const result = await pool.query(
      `INSERT INTO elevators (
         site_id, customer_id, address, client_phone, maintenance_date, status,
         maintenance_status, monthly_fee, payment_status, last_paid_date, company_id
       )
       VALUES ($1, $2, $3, $4, $5, $6, 'pending', $7, $8, $9, $10)
       RETURNING *`,
      [
        site_id || null,
        customer_id || null,
        address.trim(),
        client_phone || null,
        maintenance_date || null,
        status,
        fee,
        payStatus,
        payStatus === 'paid' ? new Date().toISOString().slice(0, 10) : null,
        req.user.company_id
      ]
    );
    const row = result.rows[0];
    if (!canFinance) {
      delete row.monthly_fee;
      delete row.payment_status;
      delete row.last_paid_date;
    }
    res.status(201).json(row);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Update maintenance status / fee / payment
router.patch(
  '/:id',
  requireAuth,
  requireRole('owner', 'admin', 'manager', 'maintenance_tech', 'repair_tech'),
  async (req, res) => {
    const {
      address,
      client_phone,
      maintenance_date,
      status,
      maintenance_status,
      monthly_fee,
      payment_status
    } = req.body;

    try {
      const canFinance = await hasFinanceAccess(req.user);
      const isManager = ['owner', 'admin', 'manager'].includes(req.user.role);

      const updates = [];
      const vals = [];
      let idx = 1;

      if (maintenance_status && ['pending', 'done'].includes(maintenance_status)) {
        updates.push(`maintenance_status = $${idx++}`);
        vals.push(maintenance_status);
        if (maintenance_status === 'done') {
          updates.push(`last_maintenance_at = CURRENT_TIMESTAMP`);
        }
      }
      if (isManager && address !== undefined) {
        updates.push(`address = $${idx++}`);
        vals.push(address);
      }
      if (isManager && client_phone !== undefined) {
        updates.push(`client_phone = $${idx++}`);
        vals.push(client_phone);
      }
      if (isManager && maintenance_date !== undefined) {
        updates.push(`maintenance_date = $${idx++}`);
        vals.push(maintenance_date || null);
      }
      if (isManager && status !== undefined) {
        updates.push(`status = $${idx++}`);
        vals.push(status);
      }
      if (canFinance && monthly_fee !== undefined) {
        updates.push(`monthly_fee = $${idx++}`);
        vals.push(Number(monthly_fee || 0));
      }
      if (canFinance && payment_status && ['paid', 'unpaid'].includes(payment_status)) {
        updates.push(`payment_status = $${idx++}`);
        vals.push(payment_status);
        updates.push(`last_paid_date = ${payment_status === 'paid' ? 'CURRENT_DATE' : 'NULL'}`);
      }

      if (!updates.length) {
        return res.status(400).json({ error: 'لا توجد بيانات للتحديث' });
      }

      vals.push(req.params.id, req.user.company_id);
      const result = await pool.query(
        `UPDATE elevators SET ${updates.join(', ')}
         WHERE id = $${idx++} AND company_id = $${idx}
         RETURNING *`,
        vals
      );

      if (!result.rows.length) return res.status(404).json({ error: 'السجل غير موجود' });

      if (maintenance_status === 'done') {
        await pool.query(
          `INSERT INTO maintenance_logs (company_id, elevator_id, log_type, note, done_by)
           VALUES ($1, $2, 'done', 'تمت الصيانة', $3)`,
          [req.user.company_id, req.params.id, req.user.id]
        );
      }

      const row = result.rows[0];
      if (!canFinance) {
        delete row.monthly_fee;
        delete row.payment_status;
        delete row.last_paid_date;
      }
      res.json(row);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  }
);

// Send a maintenance note / alert to manager
router.post(
  '/:id/note',
  requireAuth,
  requireRole('owner', 'admin', 'manager', 'maintenance_tech', 'repair_tech'),
  async (req, res) => {
    const { note } = req.body;
    if (!note || !note.trim()) {
      return res.status(400).json({ error: 'اكتب الملاحظة أولاً' });
    }
    try {
      const check = await pool.query(
        'SELECT id FROM elevators WHERE id = $1 AND company_id = $2',
        [req.params.id, req.user.company_id]
      );
      if (!check.rows.length) return res.status(404).json({ error: 'المصعد غير موجود' });

      const result = await pool.query(
        `INSERT INTO maintenance_logs (company_id, elevator_id, log_type, note, done_by)
         VALUES ($1, $2, 'note', $3, $4)
         RETURNING *`,
        [req.user.company_id, req.params.id, note.trim(), req.user.id]
      );
      res.status(201).json(result.rows[0]);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  }
);

// Delete maintenance record safely
router.delete('/:id', requireAuth, requireRole('owner', 'admin', 'manager'), async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      'UPDATE maintenance_tickets SET elevator_id = NULL WHERE elevator_id = $1 AND company_id = $2',
      [req.params.id, req.user.company_id]
    );
    await client.query(
      'DELETE FROM elevator_tasks WHERE elevator_id = $1 AND company_id = $2',
      [req.params.id, req.user.company_id]
    );
    const result = await client.query(
      'DELETE FROM elevators WHERE id = $1 AND company_id = $2 RETURNING id',
      [req.params.id, req.user.company_id]
    );
    if (!result.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'السجل غير موجود' });
    }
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
