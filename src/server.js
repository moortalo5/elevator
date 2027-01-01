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
                            // 1) جدول الشركات وعدد المقاعد وحالة الاشتراك
    await pool.query(`
      CREATE TABLE IF NOT EXISTS companies (
        id SERIAL PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        max_seats INTEGER DEFAULT 5,
        subscription_status VARCHAR(30) DEFAULT 'trial',
        expires_at TIMESTAMP DEFAULT (CURRENT_TIMESTAMP + INTERVAL '30 days'),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // 2) إضافة شركة افتراضية أولى لربط أي بيانات قديمة بها
    await pool.query(`
      INSERT INTO companies (id, name, max_seats, subscription_status)
      VALUES (1, 'الشركة الرئيسية', 5, 'active')
      ON CONFLICT (id) DO NOTHING;
    `);
    await pool.query(`
      SELECT setval(pg_get_serial_sequence('companies', 'id'), GREATEST((SELECT COALESCE(MAX(id), 1) FROM companies), 1));
    `);

    // 3) إضافة company_id لكل الجداول الأساسية بدون حذف البيانات القديمة
    const tables = ['users', 'customers', 'sites', 'elevators', 'elevator_tasks', 'maintenance_tickets', 'spare_parts'];
    for (const tbl of tables) {
      await pool.query(`ALTER TABLE ${tbl} ADD COLUMN IF NOT EXISTS company_id INTEGER REFERENCES companies(id);`);
      await pool.query(`UPDATE ${tbl} SET company_id = 1 WHERE company_id IS NULL;`);
    }
                      await pool.query('ALTER TABLE maintenance_tickets ADD COLUMN IF NOT EXISTS assigned_to INTEGER REFERENCES users(id);');
    await pool.query('ALTER TABLE maintenance_tickets ADD COLUMN IF NOT EXISTS resolution_note TEXT;');
    await pool.query('ALTER TABLE maintenance_tickets ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP;');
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
                                                
