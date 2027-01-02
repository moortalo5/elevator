import express from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import pool from '../db/index.js';
import { requireAuth, requireRole } from '../middleware/auth.js';

const router = express.Router();
const JWT_SECRET = process.env.JWT_SECRET || 'dev_secret_change_me';

const ALLOWED_TEAM_ROLES = [
  'manager',
  'mechanical_eng',
  'electrical_eng',
  'maintenance_tech',
  'repair_tech'
];

// Register new company + owner
router.post('/register', async (req, res) => {
  const { company_name, name, email, password } = req.body;
  if (!company_name || !name || !email || !password) {
    return res.status(400).json({ error: 'كل الحقول مطلوبة' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const exists = await client.query('SELECT id FROM users WHERE LOWER(email) = LOWER($1)', [email.trim()]);
    if (exists.rows.length > 0) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'البريد الإلكتروني مسجل بالفعل' });
    }

    const companyRes = await client.query(
      `INSERT INTO companies (name, max_seats, subscription_status, expires_at)
       VALUES ($1, 5, 'trial', CURRENT_TIMESTAMP + INTERVAL '30 days')
       RETURNING id, name, max_seats, subscription_status, expires_at`,
      [company_name.trim()]
    );
    const company = companyRes.rows[0];

    const passwordHash = await bcrypt.hash(password, 10);
    const userRes = await client.query(
      `INSERT INTO users (name, email, role, password_hash, company_id, can_view_finance)
       VALUES ($1, $2, 'owner', $3, $4, TRUE)
       RETURNING id, name, email, role, company_id, can_view_finance`,
      [name.trim(), email.trim().toLowerCase(), passwordHash, company.id]
    );
    const user = userRes.rows[0];

    await client.query('COMMIT');

    const token = jwt.sign(
      {
        id: user.id,
        role: user.role,
        name: user.name,
        company_id: user.company_id,
        can_view_finance: true
      },
      JWT_SECRET,
      { expiresIn: '30d' }
    );

    res.status(201).json({ token, user, company });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// Login
router.post('/login', async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) {
    return res.status(400).json({ error: 'أدخل البريد الإلكتروني وكلمة المرور' });
  }
  try {
    const result = await pool.query(
      `SELECT u.id, u.name, u.email, u.role, u.password_hash, u.company_id, u.can_view_finance,
              c.name AS company_name, c.max_seats, c.subscription_status, c.expires_at
       FROM users u
       LEFT JOIN companies c ON c.id = u.company_id
       WHERE LOWER(u.email) = LOWER($1)`,
      [email.trim()]
    );
    if (result.rows.length === 0) {
      return res.status(401).json({ error: 'بيانات الدخول غير صحيحة' });
    }
    const row = result.rows[0];
    if (!row.password_hash) {
      return res.status(401).json({ error: 'هذا الحساب ليس له كلمة مرور' });
    }
    const ok = await bcrypt.compare(password, row.password_hash);
    if (!ok) {
      return res.status(401).json({ error: 'بيانات الدخول غير صحيحة' });
    }

    const canViewFinance = ['owner', 'admin'].includes(row.role) ? true : Boolean(row.can_view_finance);
    const user = {
      id: row.id,
      name: row.name,
      email: row.email,
      role: row.role,
      company_id: row.company_id,
      can_view_finance: canViewFinance
    };
    const company = {
      id: row.company_id,
      name: row.company_name,
      max_seats: row.max_seats,
      subscription_status: row.subscription_status,
      expires_at: row.expires_at
    };

    const token = jwt.sign(
      {
        id: user.id,
        role: user.role,
        name: user.name,
        company_id: user.company_id,
        can_view_finance: canViewFinance
      },
      JWT_SECRET,
      { expiresIn: '30d' }
    );

    res.json({ token, user, company });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get current user fresh permissions
router.get('/me', requireAuth, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT u.id, u.name, u.email, u.role, u.company_id, u.can_view_finance,
              c.name AS company_name, c.max_seats, c.subscription_status, c.expires_at
       FROM users u
       LEFT JOIN companies c ON c.id = u.company_id
       WHERE u.id = $1`,
      [req.user.id]
    );
    if (!result.rows.length) return res.status(404).json({ error: 'المستخدم غير موجود' });
    const row = result.rows[0];
    const canViewFinance = ['owner', 'admin'].includes(row.role) ? true : Boolean(row.can_view_finance);
    res.json({
      user: {
        id: row.id,
        name: row.name,
        email: row.email,
        role: row.role,
        company_id: row.company_id,
        can_view_finance: canViewFinance
      },
      company: {
        id: row.company_id,
        name: row.company_name,
        max_seats: row.max_seats,
        subscription_status: row.subscription_status,
        expires_at: row.expires_at
      }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// List team members + seat count (excluding owner)
router.get('/team', requireAuth, requireRole('owner', 'admin', 'manager'), async (req, res) => {
  try {
    const membersRes = await pool.query(
      `SELECT id, name, email, role, can_view_finance, created_at
       FROM users
       WHERE company_id = $1
       ORDER BY id ASC`,
      [req.user.company_id]
    );
    const compRes = await pool.query(
      `SELECT max_seats FROM companies WHERE id = $1`,
      [req.user.company_id]
    );
    const usedSeats = membersRes.rows.filter(m => m.role !== 'owner').length;
    const maxSeats = compRes.rows[0]?.max_seats ?? 5;
    res.json({ members: membersRes.rows, used_seats: usedSeats, max_seats: maxSeats });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Add team member (owner/admin/manager)
router.post('/team', requireAuth, requireRole('owner', 'admin', 'manager'), async (req, res) => {
  const { name, email, password, role, can_view_finance } = req.body;
  if (!name || !email || !password || !role) {
    return res.status(400).json({ error: 'كل البيانات مطلوبة' });
  }
  if (!ALLOWED_TEAM_ROLES.includes(role)) {
    return res.status(400).json({ error: 'الدور الوظيفي غير صحيح' });
  }
  try {
    const compRes = await pool.query(`SELECT max_seats FROM companies WHERE id = $1`, [req.user.company_id]);
    const maxSeats = compRes.rows[0]?.max_seats ?? 5;

    const countRes = await pool.query(
      `SELECT COUNT(*)::int AS cnt FROM users WHERE company_id = $1 AND role <> 'owner'`,
      [req.user.company_id]
    );
    if (countRes.rows[0].cnt >= maxSeats) {
      return res.status(400).json({ error: `تم الوصول للحد الأقصى للمقاعد (${maxSeats} أفراد غير صاحب الشركة)` });
    }

    const exists = await pool.query(`SELECT id FROM users WHERE LOWER(email) = LOWER($1)`, [email.trim()]);
    if (exists.rows.length > 0) {
      return res.status(409).json({ error: 'البريد الإلكتروني مستخدم بالفعل' });
    }

    const allowFinance =
      ['owner', 'admin'].includes(req.user.role) && role === 'manager'
        ? Boolean(can_view_finance)
        : false;

    const passwordHash = await bcrypt.hash(password, 10);
    const result = await pool.query(
      `INSERT INTO users (name, email, role, password_hash, company_id, can_view_finance)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, name, email, role, can_view_finance, created_at`,
      [name.trim(), email.trim().toLowerCase(), role, passwordHash, req.user.company_id, allowFinance]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Toggle manager finance permission (owner/admin only)
router.patch('/team/:id/permissions', requireAuth, requireRole('owner', 'admin'), async (req, res) => {
  const { can_view_finance } = req.body;
  try {
    const result = await pool.query(
      `UPDATE users
       SET can_view_finance = $1
       WHERE id = $2 AND company_id = $3 AND role = 'manager'
       RETURNING id, name, email, role, can_view_finance`,
      [Boolean(can_view_finance), req.params.id, req.user.company_id]
    );
    if (!result.rows.length) {
      return res.status(404).json({ error: 'المدير غير موجود' });
    }
    res.json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Delete team member (owner/admin only)
router.delete('/team/:id', requireAuth, requireRole('owner', 'admin'), async (req, res) => {
  try {
    if (Number(req.params.id) === Number(req.user.id)) {
      return res.status(400).json({ error: 'لا يمكنك حذف حسابك الشخصي' });
    }
    const result = await pool.query(
      `DELETE FROM users
       WHERE id = $1 AND company_id = $2 AND role <> 'owner'
       RETURNING id`,
      [req.params.id, req.user.company_id]
    );
    if (!result.rows.length) {
      return res.status(404).json({ error: 'العضو غير موجود أو لا يمكن حذفه' });
    }
    res.json({ deleted: true, id: req.params.id });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
