# Dopewear

A full-stack fashion price tracker. It collects products from Zara, Mango and Massimo Dutti (Turkey), keeps their price history, and emails you when something on your watchlist drops.

**Live:** https://dopewear.app

The API runs on a free Render instance, so the first request can take up to a minute.

## What it does

- Browse and search 10,000+ products with filters for brand, department, size, colour, price and discount
- Price history chart for every product
- Watchlist with a target price, and email alerts when a price drops
- Sign up with an email code or Google
- Admin dashboard to run scrapers, see run history and choose the homepage campaign

## Stack

| Part | Tools |
| --- | --- |
| Frontend | React 19, TypeScript, Redux Toolkit, Tailwind CSS, Recharts, Vite |
| Backend | Node.js, Express 5, TypeScript, JWT, Passport (Google OAuth) |
| Data | MySQL (mysql2, hand-written SQL), Redis |
| Jobs | BullMQ workers, GitHub Actions |
| Scraping | Puppeteer |
| Hosting | Vercel (frontend), Render (API) |

## How it works

```mermaid
flowchart LR
  A[GitHub Actions<br>one job per brand and department] --> B[Puppeteer scrapers]
  B --> C[(Database)]
  B --> D[Redis / BullMQ queue]
  D --> E[Price alert worker] --> F[Email]
  C --> G[Express API] --> H[React app]
```

- **One pipeline, three brands.** Each brand supplies three functions (get categories, get product links, read a product). `runScraperPipeline.ts` handles retries, validation, saving and counting for all of them.
- **Less repeated work.** In `daily` mode, products seen in the last 7 days are skipped unless they sit in a category that changes often, such as sale or new in.
- **Fails safely.** After 5 failed products in a row the scraper leaves that category instead of hammering the site. Each brand and department is a separate job, so one failure does not stop the others.
- **Alerts run in the background.** When a scrape ends, it queues a job. A worker compares prices with watchlists and sends the emails.

The scheduled scrape is paused right now. The site keeps serving the last collected prices.

## Database

A relational MySQL schema: products, brands, departments, categories, images, sizes, price history, users, watchlists and scraper runs. Each product save runs in a transaction, so a failed scrape never leaves half a product. The schema is in `clothing-backend/db/schema.sql`.

## Run it locally

You need Node 20, MySQL 8 and Redis. Load `clothing-backend/db/schema.sql` into an empty database first.

```bash
# API
cd clothing-backend
npm install
npm run dev

# Web app, in a second terminal
cd clothing-frontend
npm install
npm run dev
```

`clothing-backend/.env`

```
MYSQL_HOST=localhost
MYSQL_PORT=3306
MYSQL_USER=
MYSQL_PASSWORD=
MYSQL_DATABASE=dopewear
REDIS_URL=
JWT_SECRET=
CLIENT_URL=http://localhost:5173
API_URL=http://localhost:8080
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
BREVO_API_KEY=
GMAIL_USER=
PORT=8080
```

`clothing-frontend/.env`

```
VITE_API_URL=http://localhost:8080
```

Tests: `cd clothing-backend && npm test`

## Project layout

```
clothing-backend/src
  controllers/   API handlers
  queues/        BullMQ queues and email workers
  scrapers/      shared pipeline and one file per brand
clothing-frontend/src
  pages/  components/  store/  services/
.github/workflows/scraper.yml
```
