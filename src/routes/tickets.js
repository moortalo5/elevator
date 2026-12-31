import { Router } from 'express';
import pool from '../db/index.js';

const router = Router();

router.get('/', async (req, res) => {
  try {
      const { elevator_id, status, priority } = req.query;
          let query = 'SELECT * FROM maintenance_tickets WHERE 1=1';
              const params = [];
                  if (elevator_id) {
                        params.push(elevator_id);
                              query += ` AND elevator_id = $${params.length}`;
                                  }
                                      if (status) {
                                            params.push(status);
                                                  query += ` AND status = $${params.length}`;
                                                      }
                                                          if (priority) {
                                                                params.push(priority);
                                                                      query += ` AND priority = $${params.length}`;
                                                                          }
                                                                              const result = await pool.query(query, params);
                                                                                  res.json(result.rows);
                                                                                    } catch (err) {
                                                                                        res.status(500).json({ error: err.message });
                                                                                          }
                                                                                          });

                                                                                          router.post('/', async (req, res) => {
                                                                                            try {
                                                                                                const { elevator_id, title, description, priority, created_by } = req.body;
                                                                                                    const result = await pool.query(
                                                                                                          `INSERT INTO maintenance_tickets (elevator_id, title, description, priority, status, created_by)
                                                                                                                 VALUES ($1, $2, $3, $4, 'open', $5) RETURNING *`,
                                                                                                                       [elevator_id, title, description, priority, created_by]
                                                                                                                           );
                                                                                                                               res.status(201).json(result.rows[0]);
                                                                                                                                 } catch (err) {
                                                                                                                                     res.status(500).json({ error: err.message });

                                                                                                                                       }
                                                                                                                                       });

                                                                                                                                       export default router;
