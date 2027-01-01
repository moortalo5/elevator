import express from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import pool from '../db/index.js';

const router = express.Router();
const JWT_SECRET = process.env.JWT_SECRET || 'elevator-dev-secret-change-in-prod';

router.post('/register', async (req, res) => {
  try {
      const { name, email, password, role } = req.body;
          if (!name || !email || !password) {
                return res.status(400).json({ error: 'الاسم والبريد وكلمة المرور مطلوبة' });
                    }
                        const passwordHash = await bcrypt.hash(password, 10);
                            const result = await pool.query(
                                  'INSERT INTO users (name, email, password_hash, role) VALUES ($1, $2, $3, $4) RETURNING id, name, email, role, created_at',
                                        [name, email.toLowerCase().trim(), passwordHash, role === 'admin' ? 'admin' : 'technician']
                                            );
                                                const user = result.rows[0];
                                                    const token = jwt.sign({ id: user.id, role: user.role, name: user.name }, JWT_SECRET, { expiresIn: '7d' });
                                                        res.status(201).json({ token, user });
                                                          } catch (err) {
                                                              if (err.code === '23505') {
                                                                    return res.status(409).json({ error: 'البريد الإلكتروني مسجل بالفعل' });
                                                                        }
                                                                            res.status(500).json({ error: err.message });
                                                                              }
                                                                              });

                                                                              router.post('/login', async (req, res) => {
                                                                                try {
                                                                                    const { email, password } = req.body;
                                                                                        if (!email || !password) {
                                                                                              return res.status(400).json({ error: 'أدخل البريد الإلكتروني وكلمة المرور' });
                                                                                                  }
                                                                                                      const result = await pool.query(
                                                                                                            'SELECT id, name, email, role, password_hash FROM users WHERE email = $1',
                                                                                                                  [email.toLowerCase().trim()]
                                                                                                                      );
                                                                                                                          const user = result.rows[0];
                                                                                                                              if (!user || !user.password_hash) {
                                                                                                                                    return res.status(401).json({ error: 'بيانات الدخول غير صحيحة' });
                                                                                                                                        }
                                                                                                                                            const ok = await bcrypt.compare(password, user.password_hash);
                                                                                                                                                if (!ok) {
                                                                                                                                                      return res.status(401).json({ error: 'بيانات الدخول غير صحيحة' });
                                                                                                                                                          }
                                                                                                                                                              const token = jwt.sign({ id: user.id, role: user.role, name: user.name }, JWT_SECRET, { expiresIn: '7d' });
                                                                                                                                                                  res.json({ token, user: { id: user.id, name: user.name, email: user.email, role: user.role } });
                                                                                                                                                                    } catch (err) {
                                                                                                                                                                        res.status(500).json({ error: err.message });
                                                                                                                                                                          }
                                                                                                                                                                          });

                                                                                                                                                                          export default router;
                                                                                                                                                                          