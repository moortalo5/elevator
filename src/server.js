import express from 'express';
import pool from './db/index.js';
import customerRouter from './routes/customers.js';
import siteRouter from './routes/sites.js';
import elevatorsRouter from './routes/elevators.js';
import taskRouter from './routes/tasks.js';
import ticketRouter from './routes/tickets.js';

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(express.static('public'));

app.use('/api/customers', customerRouter);
app.use('/api/sites', siteRouter);
app.use('/api/elevators', elevatorsRouter);
app.use('/api/tasks', taskRouter);
app.use('/api/tickets', ticketRouter);

app.get('/api/health', async (req, res) => {
  try {
      const result = await pool.query('SELECT NOW()');
          res.json({ status: 'ok', time: result.rows[0].now });
            } catch (err) {
                res.status(500).json({ error: err.message });
                  }
                  });

                  app.listen(PORT, () => {
                    console.log(`Server running on port ${PORT}`);
                    });
