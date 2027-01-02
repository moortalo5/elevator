import express from 'express';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import pool from './db/index.js';
import bcrypt from 'bcryptjs';

import authRoutes from './routes/auth.js';
import customerRoutes from './routes/customers.js';
import siteRoutes from './routes/sites.js';
import elevatorRoutes from './routes/elevators.js';
import taskRoutes from './routes/tasks.js';
import ticketRoutes from './routes/tickets.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(express.json());

// Serve static frontend files (PWA)
const publicDir = path.join(__dirname, '../public');
app.use(express.static(publicDir));

// Health check
app.get('/api/health', async (req, res) => {
  try {
    const result = await pool.query('SELECT NOW() AS time');
    res.json({ status: 'ok', time: result.rows[0].time });
  } catch (err) {
    res.status(500).json({ status: 'error', error: err.message });
  }
});

// API routes
app.use('/api/auth', authRoutes);
app.use('/api/customers', customerRoutes);
app.use('/api/sites', siteRoutes);
app.use('/api/elevators', elevatorRoutes);
app.use('/api/tasks', taskRoutes);
app.use('/api/tickets', ticketRoutes);

// Express 5 safe SPA fallback (non-API GET requests)
app.use((req, res, next) => {
  if (req.method === 'GET' && !req.path.startsWith('/api/')) {
    return res.sendFile(path.join(publicDir, 'index.html'));
  }
  next();
});

// Initialize schema & run safe idempotent migrations
async function initDB() {
  const client = await pool.connect();
  try {
    // 1. Run base schema.sql if present
    const schemaPath = path.join(__dirname, 'db', 'schema.sql');
    if (fs.existsSync(schemaPath)) {
      const schemaSql = fs.readFileSync(schemaPath, 'utf8');
      await client.query(schemaSql);
    }

    // 2. Companies table (multi-tenancy)
    await client.query(`
      CREATE TABLE IF NOT EXISTS companies (
        id SERIAL PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        max_seats INTEGER DEFAULT 5,
        subscription_status VARCHAR(50) DEFAULT 'trial',
        expires_at TIMESTAMP DEFAULT (CURRENT_TIMESTAMP + INTERVAL '30 days'),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // Ensure default company id = 1 exists
    await client.query(`
      INSERT INTO companies (id, name, max_seats, subscription_status)
      VALUES (1, 'الشركة الرئيسية', 5, 'active')
      ON CONFLICT (id) DO NOTHING;
    `);
    await client.query(`
      SELECT setval(
        pg_get_serial_sequence('companies', 'id'),
        GREATEST((SELECT COALESCE(MAX(id), 1) FROM companies), 1)
      );
    `);

    // 3. Users migrations
    await client.query(`
      ALTER TABLE users
      ADD COLUMN IF NOT EXISTS password_hash VARCHAR(255),
      ADD COLUMN IF NOT EXISTS company_id INTEGER REFERENCES companies(id),
      ADD COLUMN IF NOT EXISTS can_view_finance BOOLEAN DEFAULT FALSE;
    `);
    await client.query(`UPDATE users SET company_id = 1 WHERE company_id IS NULL;`);

    // 4. Customers migrations (type + owner-only finance fields)
    await client.query(`
      ALTER TABLE customers
      ADD COLUMN IF NOT EXISTS company_id INTEGER REFERENCES companies(id),
      ADD COLUMN IF NOT EXISTS customer_type VARCHAR(30) DEFAULT 'site',
      ADD COLUMN IF NOT EXISTS total_amount NUMERIC(12, 2) DEFAULT 0,
      ADD COLUMN IF NOT EXISTS paid_amount NUMERIC(12, 2) DEFAULT 0,
      ADD COLUMN IF NOT EXISTS next_payment_date DATE,
      ADD COLUMN IF NOT EXISTS billing_note TEXT;
    `);
    await client.query(`UPDATE customers SET company_id = 1 WHERE company_id IS NULL;`);

    // 5. Customer payments ledger (new table)
    await client.query(`
      CREATE TABLE IF NOT EXISTS customer_payments (
        id SERIAL PRIMARY KEY,
        company_id INTEGER REFERENCES companies(id),
        customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
        amount NUMERIC(12, 2) NOT NULL,
        payment_date DATE DEFAULT CURRENT_DATE,
        note TEXT,
        recorded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // 6. Sites migrations (new vs followup + extra details)
    await client.query(`
      ALTER TABLE sites
      ADD COLUMN IF NOT EXISTS company_id INTEGER REFERENCES companies(id),
      ADD COLUMN IF NOT EXISTS site_type VARCHAR(30) DEFAULT 'new',
      ADD COLUMN IF NOT EXISTS stage VARCHAR(100),
      ADD COLUMN IF NOT EXISTS floors_count INTEGER,
      ADD COLUMN IF NOT EXISTS contact_phone VARCHAR(50),
      ADD COLUMN IF NOT EXISTS notes TEXT,
      ADD COLUMN IF NOT EXISTS assigned_to INTEGER REFERENCES users(id) ON DELETE SET NULL;
    `);
    await client.query(`UPDATE sites SET company_id = 1 WHERE company_id IS NULL;`);

    // 7. Elevators / Maintenance migrations
    await client.query(`
      ALTER TABLE elevators
      ALTER COLUMN serial_number DROP NOT NULL;
    `);
    await client.query(`
      ALTER TABLE elevators
      ADD COLUMN IF NOT EXISTS company_id INTEGER REFERENCES companies(id),
      ADD COLUMN IF NOT EXISTS customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
      ADD COLUMN IF NOT EXISTS address VARCHAR(255),
      ADD COLUMN IF NOT EXISTS client_phone VARCHAR(50),
      ADD COLUMN IF NOT EXISTS maintenance_date DATE,
      ADD COLUMN IF NOT EXISTS maintenance_status VARCHAR(30) DEFAULT 'pending',
      ADD COLUMN IF NOT EXISTS last_maintenance_at TIMESTAMP,
      ADD COLUMN IF NOT EXISTS monthly_fee NUMERIC(12, 2) DEFAULT 0,
      ADD COLUMN IF NOT EXISTS payment_status VARCHAR(20) DEFAULT 'unpaid',
      ADD COLUMN IF NOT EXISTS last_paid_date DATE;
    `);
    await client.query(`UPDATE elevators SET company_id = 1 WHERE company_id IS NULL;`);
    await client.query(`UPDATE elevators SET maintenance_status = 'pending' WHERE maintenance_status IS NULL;`);
    await client.query(`UPDATE elevators SET payment_status = 'unpaid' WHERE payment_status IS NULL;`);

    // 8. Maintenance tickets migrations
    await client.query(`
      ALTER TABLE maintenance_tickets
      ADD COLUMN IF NOT EXISTS company_id INTEGER REFERENCES companies(id),
      ADD COLUMN IF NOT EXISTS assigned_to INTEGER REFERENCES users(id) ON DELETE SET NULL,
      ADD COLUMN IF NOT EXISTS resolution_note TEXT,
      ADD COLUMN IF NOT EXISTS source_type VARCHAR(30) DEFAULT 'ticket',
      ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP;
    `);
    await client.query(`UPDATE maintenance_tickets SET company_id = 1 WHERE company_id IS NULL;`);

    // 9. Maintenance logs & manager notes (new table)
    await client.query(`
      CREATE TABLE IF NOT EXISTS maintenance_logs (
        id SERIAL PRIMARY KEY,
        company_id INTEGER REFERENCES companies(id),
        elevator_id INTEGER REFERENCES elevators(id) ON DELETE CASCADE,
        log_type VARCHAR(30) DEFAULT 'done',
        note TEXT,
        done_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        forwarded_to INTEGER REFERENCES users(id) ON DELETE SET NULL,
        ticket_id INTEGER REFERENCES maintenance_tickets(id) ON DELETE SET NULL,
        done_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // 10. Tasks & Spare Parts company_id safety
    await client.query(`
      ALTER TABLE elevator_tasks
      ADD COLUMN IF NOT EXISTS company_id INTEGER REFERENCES companies(id);
    `);
    await client.query(`UPDATE elevator_tasks SET company_id = 1 WHERE company_id IS NULL;`);

    await client.query(`
      ALTER TABLE spare_parts
      ADD COLUMN IF NOT EXISTS company_id INTEGER REFERENCES companies(id);
    `);
    await client.query(`UPDATE spare_parts SET company_id = 1 WHERE company_id IS NULL;`);

    // Seed fake demo company & 6 test accounts (idempotent)
    let demoCompRes = await client.query(
      `SELECT id FROM companies WHERE name = 'شركة تجريبية للاختبار' LIMIT 1`
    );
    let demoCompId;
    if (demoCompRes.rows.length > 0) {
      demoCompId = demoCompRes.rows[0].id;
    } else {
      const ins = await client.query(
        `INSERT INTO companies (name, max_seats, subscription_status, expires_at)
         VALUES ('شركة تجريبية للاختبار', 5, 'active', CURRENT_TIMESTAMP + INTERVAL '365 days')
         RETURNING id`
      );
      demoCompId = ins.rows[0].id;
    }

    const demoUsers = [
      { name: 'صاحب الشركة (تجريبي)', email: '000000', role: 'owner', pass: '000000', fin: true },
      { name: 'المدير (تجريبي)', email: '111111', role: 'manager', pass: '111111', fin: false },
      { name: 'مهندس ميكانيكا (تجريبي)', email: '222222', role: 'mechanical_eng', pass: '222222', fin: false },
      { name: 'مهندس كهرباء (تجريبي)', email: '333333', role: 'electrical_eng', pass: '333333', fin: false },
      { name: 'فني أعطال (تجريبي)', email: '444444', role: 'repair_tech', pass: '444444', fin: false },
      { name: 'فني صيانة (تجريبي)', email: '555555', role: 'maintenance_tech', pass: '555555', fin: false }
    ];

    for (const u of demoUsers) {
      const hash = await bcrypt.hash(u.pass, 10);
      await client.query(
        `INSERT INTO users (name, email, role, password_hash, company_id, can_view_finance)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (email) DO NOTHING`,
        [u.name, u.email, u.role, hash, demoCompId, u.fin]
      );
    }
    console.log('✅ Database initialized and migrated successfully.');
  } catch (err) {
    console.error('❌ Database initialization error:', err);
    throw err;
  } finally {
    client.release();
  }
}

const PORT = process.env.PORT || 8080;

initDB()
  .then(() => {
    app.listen(PORT, '0.0.0.0', () => {
      console.log(`🚀 Server running on port ${PORT}`);
    });
  })
  .catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
