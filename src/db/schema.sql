CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
          email VARCHAR(255) UNIQUE NOT NULL,
            role VARCHAR(50) DEFAULT 'technician',
              created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
              );

              CREATE TABLE IF NOT EXISTS customers (
                id SERIAL PRIMARY KEY,
                  name VARCHAR(255) NOT NULL,
                    phone VARCHAR(50),
                      email VARCHAR(255),
                        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
                        );

                        CREATE TABLE IF NOT EXISTS sites (
                          id SERIAL PRIMARY KEY,
                            customer_id INTEGER REFERENCES customers(id),
                              name VARCHAR(255) NOT NULL,
                                address VARCHAR(255),
                                  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
                                  );

                                  CREATE TABLE IF NOT EXISTS elevators (
                                    id SERIAL PRIMARY KEY,
                                      site_id INTEGER REFERENCES sites(id),
                                        serial_number VARCHAR(100) UNIQUE NOT NULL,
                                          model VARCHAR(100),
                                            install_date DATE,
                                              status VARCHAR(50) DEFAULT 'active'
                                              );

                                              CREATE TABLE IF NOT EXISTS elevator_tasks (
                                                id SERIAL PRIMARY KEY,
                                                  elevator_id INTEGER REFERENCES elevators(id),
                                                    title VARCHAR(255) NOT NULL,
                                                      description TEXT,
                                                        status VARCHAR(50) DEFAULT 'pending',
                                                          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
                                                          );

                                                          CREATE TABLE IF NOT EXISTS maintenance_tickets (
                                                            id SERIAL PRIMARY KEY,
                                                              elevator_id INTEGER REFERENCES elevators(id),
                                                                title VARCHAR(255) NOT NULL,
                                                                  description TEXT,
                                                                    priority VARCHAR(50) DEFAULT 'normal',
                                                                      status VARCHAR(50) DEFAULT 'open',
                                                                        created_by INTEGER REFERENCES users(id),
                                                                          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
                                                                          );

                                                                          CREATE TABLE IF NOT EXISTS spare_parts (
                                                                            id SERIAL PRIMARY KEY,
                                                                              name VARCHAR(255) NOT NULL,
                                                                                quantity INTEGER DEFAULT 0
                                                                                );

                                                                                CREATE TABLE IF NOT EXISTS ticket_parts (
                                                                                  id SERIAL PRIMARY KEY,
                                                                                    ticket_id INTEGER REFERENCES maintenance_tickets(id),
                                                                                      part_id INTEGER REFERENCES spare_parts(id),
                                                                                        quantity INTEGER NOT NULL
                                                                                        );
                                                                                        
)