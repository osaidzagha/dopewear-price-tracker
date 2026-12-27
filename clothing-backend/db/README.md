# MySQL cutover

The code on this branch needs MySQL. The live API still uses MongoDB, so merge only after these steps:

1. Create the production database and load `db/schema.sql`.
2. Run `npx tsx db/copyFromMongo.ts` with `MONGO_URI` and the five `MYSQL_*` values set. It copies products, images, price history, users, watchlists and scraper runs, only reads MongoDB, and refuses to run on a database that already has products.
3. On Render, set `MYSQL_HOST`, `MYSQL_PORT`, `MYSQL_USER`, `MYSQL_PASSWORD` and `MYSQL_DATABASE`.
4. Add the same five values as GitHub Actions secrets for the scraper.
5. Merge, then check the homepage, search, login and watchlist.

The server exits on start if it cannot reach MySQL.
