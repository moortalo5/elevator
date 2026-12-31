import pkg from 'pg';
const { Pool } = pkg;

const pool = new Pool({
  connectionString: process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/elevator',
    ssl: process.env.DATABASE_URL ? { rejectUnauthorized: false } : false,
    });

    export default pool;
    