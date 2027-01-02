import express from 'express';
import pool from '../db/index.js';
import { requireAuth, requireRole } from '../middleware/auth.js';

const router = express.Router();

// Check live finance permission from DB so owner toggles apply immediately
async function hasFinanceAccess(user) {
  if (['owner', 'admin'].includes(user.role)) return true;
  if (user.role !== 'manager') return false;
  const r = await pool.query('SELECT can_view_finance FROM users WHERE id = $1', [user.id]);
  return Boolean(r.rows[0]?.can_view_finance);
}

// Get customers (hides financial fields unless authorized)
router.get('/', requireAuth, requireRole('owner', 'admin', 'manager'), async (req, res) => {
  try {
    const canFinance = await hasFinanceAccess(req.user);
    const query = canFinance
      ? `SELECT id, name, phone, email, customer_type,
                COALESCE(total_amount, 0)::numeric AS total_amount,
                COALESCE(paid_amount, 0)::numeric AS paid_amount,
                (COALESCE(total_amount, 0) - COALESCE(paid_amount, 0))::numeric AS remaining_amount,
                next_payment_date, billing_note, created_at
         FROM customers
         WHERE company_id = $1
         ORDER BY id DESC`
      : `SELECT id, name, phone, email, customer_type, created_at
         FROM customers
         WHERE company_id = $1
         ORDER BY id DESC`;

    const result = await pool.query(query, [req.user.company_id]);
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Add customer + auto-create into maintenance and/or sites
router.post('/', requireAuth, requireRole('owner', 'admin', 'manager'), async (req, res) => {
  const {
    name,
    phone,
    email,
    customer_type = 'site',
    address,
    maintenance_date,
    monthly_fee,
    total_amount,
    paid_amount,
    next_payment_date,
    billing_note
  } = req.body;

  if (!name || !name.trim()) {
    return res.status(400).json({ error: 'اسم العميل مطلوب' });
  }

  const validTypes = ['maintenance', 'site', 'both'];
  const cType = validTypes.includes(customer_type) ? customer_type : 'site';
  const canFinance = await hasFinanceAccess(req.user);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const custRes = await client.query(
      `INSERT INTO customers (
         name, phone, email, customer_type, company_id,
         total_amount, paid_amount, next_payment_date, billing_note
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING id, name, phone, email, customer_type, total_amount, paid_amount, next_payment_date, billing_note, created_at`,
      [
        name.trim(),
        phone || null,
        email || null,
        cType,
        req.user.company_id,
        canFinance ? Number(total_amount || 0) : 0,
        canFinance ? Number(paid_amount || 0) : 0,
        canFinance ? (next_payment_date || null) : null,
        canFinance ? (billing_note || null) : null
      ]
    );
    const customer = custRes.rows[0];
    const autoCreated = { site: null, elevator: null };

    // Auto-create in Sites if 'site' or 'both'
    if (cType === 'site' || cType === 'both') {
      const siteRes = await client.query(
        `INSERT INTO sites (customer_id, name, address, site_type, contact_phone, company_id)
         VALUES ($1, $2, $3, 'new', $4, $5)
         RETURNING id, name`,
        [customer.id, name.trim(), address || null, phone || null, req.user.company_id]
      );
      autoCreated.site = siteRes.rows[0];
    }

    // Auto-create in Maintenance (elevators) if 'maintenance' or 'both'
    if (cType === 'maintenance' || cType === 'both') {
      const elevRes = await client.query(
        `INSERT INTO elevators (
           site_id, customer_id, address, client_phone, maintenance_date,
           status, maintenance_status, monthly_fee, payment_status, company_id
         )
         VALUES ($1, $2, $3, $4, $5, 'active', 'pending', $6, 'unpaid', $7)
         RETURNING id, address`,
        [
          autoCreated.site?.id || null,
          customer.id,
          address || name.trim(),
          phone || null,
          maintenance_date || null,
          canFinance ? Number(monthly_fee || 0) : 0,
          req.user.company_id
        ]
      );
      autoCreated.elevator = elevRes.rows[0];
    }

    await client.query('COMMIT');

    if (!canFinance) {
      delete customer.total_amount;
      delete customer.paid_amount;
      delete customer.next_payment_date;
      delete customer.billing_note;
    }

    res.status(201).json({ customer, auto_created: autoCreated });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// Update customer financial summary (owner or authorized manager)
router.patch('/:id/finance', requireAuth, requireRole('owner', 'admin', 'manager'), async (req, res) => {
  try {
    if (!(await hasFinanceAccess(req.user))) {
      return res.status(403).json({ error: 'ليس لديك صلاحية الاطلاع أو تعديل الحسابات' });
    }
    const { total_amount, paid_amount, next_payment_date, billing_note } = req.body;
    const result = await pool.query(
      `UPDATE customers
       SET total_amount = COALESCE($1, total_amount),
           paid_amount = COALESCE($2, paid_amount),
           next_payment_date = $3,
           billing_note = COALESCE($4, billing_note)
       WHERE id = $5 AND company_id = $6
       RETURNING id, name,
                 COALESCE(total_amount, 0)::numeric AS total_amount,
                 COALESCE(paid_amount, 0)::numeric AS paid_amount,
                 (COALESCE(total_amount, 0) - COALESCE(paid_amount, 0))::numeric AS remaining_amount,
                 next_payment_date, billing_note`,
      [
        total_amount !== undefined ? Number(total_amount) : null,
        paid_amount !== undefined ? Number(paid_amount) : null,
        next_payment_date || null,
        billing_note !== undefined ? billing_note : null,
        req.params.id,
        req.user.company_id
      ]
    );
    if (!result.rows.length) return res.status(404).json({ error: 'العميل غير موجود' });
    res.json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get customer payment history
router.get('/:id/payments', requireAuth, requireRole('owner', 'admin', 'manager'), async (req, res) => {
  try {
    if (!(await hasFinanceAccess(req.user))) {
      return res.status(403).json({ error: 'ليس لديك صلاحية الاطلاع على الحسابات' });
    }
    const result = await pool.query(
      `SELECT p.id, p.amount, p.payment_date, p.note, p.created_at, u.name AS recorded_by_name
       FROM customer_payments p
       LEFT JOIN users u ON u.id = p.recorded_by
       WHERE p.customer_id = $1 AND p.company_id = $2
       ORDER BY p.payment_date DESC, p.id DESC`,
      [req.params.id, req.user.company_id]
    );
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Record a payment for customer
router.post('/:id/payments', requireAuth, requireRole('owner', 'admin', 'manager'), async (req, res) => {
  if (!(await hasFinanceAccess(req.user))) {
    return res.status(403).json({ error: 'ليس لديك صلاحية تسجيل دفعات' });
  }
  const { amount, payment_date, note, next_payment_date } = req.body;
  const numAmount = Number(amount);
  if (!numAmount || numAmount <= 0) {
    return res.status(400).json({ error: 'أدخل مبلغ دفعة صحيح' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const check = await client.query(
      'SELECT id FROM customers WHERE id = $1 AND company_id = $2',
      [req.params.id, req.user.company_id]
    );
    if (!check.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'العميل غير موجود' });
    }

    const payRes = await client.query(
      `INSERT INTO customer_payments (company_id, customer_id, amount, payment_date, note, recorded_by)
       VALUES ($1, $2, $3, COALESCE($4::date, CURRENT_DATE), $5, $6)
       RETURNING *`,
      [req.user.company_id, req.params.id, numAmount, payment_date || null, note || null, req.user.id]
    );

    const custRes = await client.query(
      `UPDATE customers
       SET paid_amount = COALESCE(paid_amount, 0) + $1,
           next_payment_date = COALESCE($2::date, next_payment_date)
       WHERE id = $3 AND company_id = $4
       RETURNING id, total_amount, paid_amount, (total_amount - paid_amount) AS remaining_amount, next_payment_date`,
      [numAmount, next_payment_date || null, req.params.id, req.user.company_id]
    );

    await client.query('COMMIT');
    res.status(201).json({ payment: payRes.rows[0], customer: custRes.rows[0] });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// Delete customer with detach / cascade support
router.delete('/:id', requireAuth, requireRole('owner', 'admin', 'manager'), async (req, res) => {
  const mode = req.query.mode;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const check = await client.query(
      'SELECT id FROM customers WHERE id = $1 AND company_id = $2',
      [req.params.id, req.user.company_id]
    );
    if (!check.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'العميل غير موجود' });
    }

    const linkedSites = await client.query(
      'SELECT COUNT(*)::int AS cnt FROM sites WHERE customer_id = $1 AND company_id = $2',
      [req.params.id, req.user.company_id]
    );

    if (linkedSites.rows[0].cnt > 0 && !mode) {
      await client.query('ROLLBACK');
      return res.status(409).json({
        error: `لا يمكن حذف العميل لأن لديه (${linkedSites.rows[0].cnt}) مواقع مسجلة. اختار طريقة الحذف:`
      });
    }

    if (mode === 'detach') {
      await client.query('UPDATE sites SET customer_id = NULL WHERE customer_id = $1 AND company_id = $2', [req.params.id, req.user.company_id]);
      await client.query('UPDATE elevators SET customer_id = NULL WHERE customer_id = $1 AND company_id = $2', [req.params.id, req.user.company_id]);
    } else if (mode === 'cascade') {
      await client.query(
        `UPDATE maintenance_tickets SET elevator_id = NULL
         WHERE elevator_id IN (
           SELECT id FROM elevators
           WHERE (site_id IN (SELECT id FROM sites WHERE customer_id = $1 AND company_id = $2) OR customer_id = $1)
             AND company_id = $2
         ) AND company_id = $2`,
        [req.params.id, req.user.company_id]
      );
      await client.query(
        `DELETE FROM elevator_tasks
         WHERE elevator_id IN (
           SELECT id FROM elevators
           WHERE (site_id IN (SELECT id FROM sites WHERE customer_id = $1 AND company_id = $2) OR customer_id = $1)
             AND company_id = $2
         ) AND company_id = $2`,
        [req.params.id, req.user.company_id]
      );
      await client.query(
        `DELETE FROM elevators WHERE (site_id IN (SELECT id FROM sites WHERE customer_id = $1 AND company_id = $2) OR customer_id = $1) AND company_id = $2`,
        [req.params.id, req.user.company_id]
      );
      await client.query('DELETE FROM sites WHERE customer_id = $1 AND company_id = $2', [req.params.id, req.user.company_id]);
    }

    await client.query('DELETE FROM customers WHERE id = $1 AND company_id = $2', [req.params.id, req.user.company_id]);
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
