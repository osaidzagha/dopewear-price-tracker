# Database

MySQL. The tables are in `schema.sql`.

- Set `MYSQL_HOST`, `MYSQL_PORT`, `MYSQL_USER`, `MYSQL_PASSWORD` and `MYSQL_DATABASE`.
- Hosted databases also need `MYSQL_SSL=true`, which turns on verified TLS. A single `MYSQL_URL` works too and always uses TLS.

The server exits on start if it cannot reach the database.

`copyFromMongo.ts` is the one-off script that moved the old data. It creates the tables, only reads the old database, and refuses to run when products already exist.
