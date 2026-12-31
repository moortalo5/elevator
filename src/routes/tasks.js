import express from 'express';
import pool from '../db/index.js';

const router = express.Router();

router.get('/', async (req, res) => {
  try {
      const result = await pool.query('SELECT * FROM elevator_tasks ORDER BY id DESC');
          res.json(result.rows);
            } catch (err) {
                res.status(500).json({ error: err.message });
                  }
                  });

                  router.post('/', async (req, res) => {
                    try {
                        const { elevator_id, title, description, status } = req.body;
                            const result = await pool.query(
                                  'INSERT INTO elevator_tasks (elevator_id, title, description, status) VALUES ($1, $2, $3, $4) RETURNING *',
                                        [elevator_id, title, description, status || 'pending']
                                            );
                                                res.status(201).json(result.rows[0]);
                                                  } catch (err) {
                                                      res.status(500).json({ error: err.message });
                                                        }
                                                        });

                                                        export default router;
                                                        