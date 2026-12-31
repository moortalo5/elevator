import express from 'express';
import pool from '../db/index.js';

const router = express.Router();

router.get('/', async (req, res) => {
  try {
      const result = await pool.query('SELECT * FROM customers ORDER BY id DESC');
          res.json(result.rows);
            } catch (err) {
                res.status(500).json({ error: err.message });
                  }
                  });

                  router.post('/', async (req, res) => {
                    try {
                        const { name, phone, email } = req.body;
                            const result = await pool.query(
                                  'INSERT INTO customers (name, phone, email) VALUES ($1, $2, $3) RETURNING *',
                                        [name, phone, email]
                                            );
                                                res.status(201).json(result.rows[0]);
                                                  } catch (err) {
                                                      res.status(500).json({ error: err.message });
                                                        }
                                                        });

                                                        export default router;
                                                        