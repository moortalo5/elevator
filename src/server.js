import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import pool from './db/index.js';
import customerRouter from './routes/customers.js';
import siteRouter from './routes/sites.js';
import elevatorsRouter from './routes/elevators.js';
import taskRouter from './routes/tasks.js';
import ticketRouter from './routes/tickets.js';
import authRouter from './routes/auth.js';


const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(express.static('public'));

app.use('/api/customers', customerRouter);
app.use('/api/sites', siteRouter);
app.use('/api/elevators', elevatorsRouter);
app.use('/api/tasks', taskRouter);
app.use('/api/tickets', ticketRouter);
app.use('/api/auth', authRouter);


app.get('/api/health', async (req, res) => {
  try {
      const result = await pool.query('SELECT NOW()');
          res.json({ status: 'ok', time: result.rows[0].now });
            } catch (err) {
                res.status(500).json({ error: err.message });
                  }
                  });

                  async function initDB() {
                    try {
                        const schema = fs.readFileSync(path.join(__dirname, 'db', 'schema.sql'), 'utf8');
                            await pool.query(schema);
                            await pool.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash VARCHAR(255);');
                                console.log('Database schema ready');
                                  } catch (err) {
                                      console.error('Schema init error:', err.message);
                                        }
                                        }

                                        initDB().then(() => {
                                          app.listen(PORT, () => {
                                              console.log(`Server running on port ${PORT}`);
                                                });
                                                });
                                                