import express from 'express';
import pool from '../db/index.js';

const router = express.Router();

router.get('/', async (req, res) => {
  try {
      const result = await pool.query('SELECT * FROM sites ORDER BY id DESC');
          res.json(result.rows);
            } catch (err) {
                res.status(500).json({ error: err.message });
                  }
                  });

                  router.post('/', async (req, res) => {
                    try {
                        const { customer_id, name, address } = req.body;
                            const result = await pool.query(
                                  'INSERT INTO sites (customer_id, name, address) VALUES ($1, $2, $3) RETURNING *',
                                        [customer_id, name, address]
                                            );
                                                res.status(201).json(result.rows[0]);
                                                  } catch (err) {
                                                      res.status(500).json({ error: err.message });
                                                        }
                                                        });

                                                        export default router;
                                                        