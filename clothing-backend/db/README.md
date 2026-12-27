# Database

MySQL. The tables are in `schema.sql`.

- Hosted: set `MYSQL_URL` (`mysql://user:password@host:port/database`). Connections use verified TLS.
- Local: set `MYSQL_HOST`, `MYSQL_PORT`, `MYSQL_USER`, `MYSQL_PASSWORD` and `MYSQL_DATABASE`.

The server exits on start if it cannot reach the database.

`copyFromMongo.ts` is the one-off script that moved the old data. It creates the tables, only reads the old database, and refuses to run when products already exist.
