import express from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import pool from '../db/index.js';
import { requireAuth, requireRole } from '../middleware/auth.js';

const router = express.Router();
const JWT_SECRET = process.env.JWT_SECRET || 'elevator-dev-secret-change-in-prod';
const ALLOWED_ROLES = ['admin', 'dispatcher', 'mechanical_eng', 'electrical_eng', 'technician'];

// تسجيل حساب مدير جديد + إنشاء شركة جديدة بفترة تجريبية 30 يوم (5 مقاعد)
router.post('/register', async (req, res) => {
  try {
    const { name, company_name, email, password } = req.body;
    if (!name || !email || !password) {
      return res.status(400).json({ error: 'الاسم والبريد وكلمة المرور مطلوبة' });
    }

    const companyResult = await pool.query(
      `INSERT INTO companies (name, max_seats, subscription_status, expires_at)
       VALUES ($1, 5, 'trial', CURRENT_TIMESTAMP + INTERVAL '30 days')
       RETURNING id, name, max_seats, subscription_status, expires_at`,
      [company_name?.trim() || `شركة ${name.trim()}`]
    );
    const company = companyResult.rows[0];

    const passwordHash = await bcrypt.hash(password, 10);
    const userResult = await pool.query(
      `INSERT INTO users (name, email, password_hash, role, company_id)
       VALUES ($1, $2, $3, 'admin', $4)
       RETURNING id, name, email, role, company_id, created_at`,
      [name.trim(), email.toLowerCase().trim(), passwordHash, company.id]
    );
    const user = userResult.rows[0];

    const token = jwt.sign(
      { id: user.id, role: user.role, name: user.name, company_id: user.company_id },
      JWT_SECRET,
      { expiresIn: '7d' }
    );
    res.status(201).json({ token, user, company });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ error: 'البريد الإلكتروني مسجل بالفعل' });
    }
    res.status(500).json({ error: err.message });
  }
});

// تسجيل الدخول لأي مستخدم (مدير / مستقبل / مهندس / فني)
router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) {
      return res.status(400).json({ error: 'أدخل البريد الإلكتروني وكلمة المرور' });
    }
    const result = await pool.query(
      `SELECT u.id, u.name, u.email, u.role, u.password_hash, u.company_id,
              c.name AS company_name, c.max_seats, c.subscription_status, c.expires_at
       FROM users u
       LEFT JOIN companies c ON c.id = u.company_id
       WHERE u.email = $1`,
      [email.toLowerCase().trim()]
    );
    const row = result.rows[0];
    if (!row || !row.password_hash) {
      return res.status(401).json({ error: 'بيانات الدخول غير صحيحة' });
    }
    const ok = await bcrypt.compare(password, row.password_hash);
    if (!ok) {
      return res.status(401).json({ error: 'بيانات الدخول غير صحيحة' });
    }

    const user = {
      id: row.id,
      name: row.name,
      email: row.email,
      role: row.role,
      company_id: row.company_id || 1
    };
    const company = {
      id: row.company_id || 1,
      name: row.company_name || 'الشركة الرئيسية',
      max_seats: row.max_seats || 5,
      subscription_status: row.subscription_status || 'active',
      expires_at: row.expires_at
    };

    const token = jwt.sign(
      { id: user.id, role: user.role, name: user.name, company_id: user.company_id },
      JWT_SECRET,
      { expiresIn: '7d' }
    );
    res.json({ token, user, company });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// عرض أعضاء فريق الشركة وعدد المقاعد المستخدمة
router.get('/team', requireAuth, requireRole('admin', 'dispatcher'), async (req, res) => {
  try {
    const companyRes = await pool.query(
      'SELECT id, name, max_seats, subscription_status, expires_at FROM companies WHERE id = $1',
      [req.user.company_id]
    );
    const membersRes = await pool.query(
      'SELECT id, name, email, role, created_at FROM users WHERE company_id = $1 ORDER BY id ASC',
      [req.user.company_id]
    );
    res.json({
      company: companyRes.rows[0],
      used_seats: membersRes.rows.length,
      members: membersRes.rows
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// إضافة عضو جديد للفريق (مهندس / فني / مستقبل) مع التحقق من حد المقاعد
router.post('/team', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    const { name, email, password, role } = req.body;
    if (!name || !email || !password || !ALLOWED_ROLES.includes(role)) {
      return res.status(400).json({ error: 'بيانات العضو أو الدور غير صحيحة' });
    }

    const companyRes = await pool.query('SELECT max_seats FROM companies WHERE id = $1', [req.user.company_id]);
    const maxSeats = companyRes.rows[0]?.max_seats || 5;
    const countRes = await pool.query('SELECT COUNT(*)::int AS total FROM users WHERE company_id = $1', [req.user.company_id]);

    if (countRes.rows[0].total >= maxSeats) {
      return res.status(403).json({
        error: `تم الوصول للحد الأقصى لعدد المقاعد في باقتك (${maxSeats} أجهزة)`
      });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const result = await pool.query(
      `INSERT INTO users (name, email, password_hash, role, company_id)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, name, email, role, company_id, created_at`,
      [name.trim(), email.toLowerCase().trim(), passwordHash, role, req.user.company_id]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ error: 'البريد الإلكتروني مسجل بالفعل' });
    }
    res.status(500).json({ error: err.message });
  }
});

export default router;
