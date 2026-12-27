/**
 * Creates the tables from db/schema.sql, then copies the live MongoDB data
 * into MySQL. MongoDB is only read, never changed.
 *
 *   MONGO_URI=... MYSQL_URL=mysql://user:password@host:port/database npx tsx db/copyFromMongo.ts
 *
 * Stops if the products table already has rows.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Pool, PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";

type Docs = AsyncIterable<any> | Iterable<any>;
export interface Source {
  products: Docs;
  users: Docs;
  runs: Docs;
}

const cut = (v: unknown, max: number) =>
  v === undefined || v === null || v === "" ? null : String(v).slice(0, max);

const urls = (v: unknown): string[] =>
  (Array.isArray(v) ? v : [])
    .filter((u): u is string => typeof u === "string" && u.length > 0)
    .filter((u) => u.length <= 1000);

const departmentOf = (raw: unknown): "MAN" | "WOMAN" | null => {
  const d = String(raw ?? "").toLowerCase();
  if (/\b(woman|women|womens|women's)\b/.test(d)) return "WOMAN";
  if (/\b(man|men|mens|men's)\b/.test(d)) return "MAN";
  return null;
};

// Early Mango products have no department, but their Turkish link names it
const departmentFromLink = (link: unknown): "MAN" | "WOMAN" | null => {
  const l = String(link ?? "").toLowerCase();
  if (/\/(kadin|kadın|kad%c4%b1n|woman|women)(\/|$)/.test(l)) return "WOMAN";
  if (/\/(erkek|man|men)(\/|$)/.test(l)) return "MAN";
  return null;
};

// Runs were saved under both brand names and scraper names, such as "zara-man"
const runBrand = (raw: unknown) =>
  String(raw ?? "")
    .toLowerCase()
    .replace(/-(man|woman)$/, "")
    .replace(/-/g, " ");

export async function loadSchema(pool: Pool) {
  const sql = readFileSync(join(__dirname, "schema.sql"), "utf8").replace(/^--.*$/gm, "");
  for (const statement of sql.split(";").map((x) => x.trim()).filter(Boolean)) {
    await pool.query(statement);
  }
}

export async function copyData(source: Source, pool: Pool) {
  const [existing] = await pool.query<RowDataPacket[]>("SELECT COUNT(*) AS n FROM products");
  if (Number(existing[0]?.n) > 0) {
    throw new Error("The products table is not empty. Start from an empty database.");
  }

  const lookup = async (table: string, id: string, name: string) => {
    const [rows] = await pool.query<RowDataPacket[]>(`SELECT ${id} AS id, ${name} AS name FROM ${table}`);
    return new Map<string, number>(rows.map((r) => [String(r.name).toLowerCase(), r.id]));
  };
  const brands = await lookup("brands", "brand_id", "brand_name");
  const departments = await lookup("departments", "department_id", "department_name");
  const categories = await lookup("categories", "category_id", "category_name");
  const productIds = new Map<string, number>();
  const report = { products: 0, users: 0, watchlist: 0, runs: 0, skipped: [] as string[] };

  const inTransaction = async (work: (c: PoolConnection) => Promise<void>) => {
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      await work(conn);
      await conn.commit();
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  };

  // Rows go in batches: one round trip per table instead of several per product
  const BATCH = 250;
  type Pending = { ext: string; brandId: number; row: any[]; doc: any; created: Date };
  let pending: Pending[] = [];

  const flush = async () => {
    if (!pending.length) return;
    const batch = pending;
    pending = [];
    await inTransaction(async (c) => {
      await c.query(
        `INSERT INTO products (brand_ext_id, brand_id, department_id, category_id, product_name, product_price,
         original_price, currency, product_link, product_color, product_description, product_composition,
         is_campaign_hero, available, last_seen_at, created_at, updated_at) VALUES ?`,
        [batch.map((b) => b.row)],
      );
      const [saved] = await c.query<RowDataPacket[]>(
        "SELECT product_id, brand_id, brand_ext_id FROM products WHERE brand_ext_id IN (?)",
        [batch.map((b) => b.ext)],
      );
      const ids = new Map(saved.map((r) => [`${r.brand_id}:${r.brand_ext_id}`, r.product_id]));
      const images: any[][] = [];
      const videos: any[][] = [];
      const sizes: any[][] = [];
      const history: any[][] = [];
      for (const { ext, brandId, doc, created } of batch) {
        const id = ids.get(`${brandId}:${ext}`);
        if (!id) throw new Error(`Product ${ext} was not saved`);
        productIds.set(ext, id);
        for (const u of urls(doc.images)) images.push([id, u]);
        for (const u of urls(doc.videos)) videos.push([id, u]);
        for (const s of (doc.sizes ?? []).filter(Boolean)) sizes.push([id, cut(s, 100)]);
        for (const h of doc.priceHistory ?? []) {
          if (typeof h?.price === "number") history.push([id, h.price, h.date ?? created]);
        }
      }
      const children: [string, string, any[][]][] = [
        ["images", "image_url", images],
        ["videos", "video_url", videos],
        ["sizes", "size_label", sizes],
        ["price_history", "price_value, recorded_at", history],
      ];
      for (const [table, columns, rows] of children) {
        for (let i = 0; i < rows.length; i += 2000) {
          await c.query(`INSERT INTO ${table} (product_id, ${columns}) VALUES ?`, [rows.slice(i, i + 2000)]);
        }
      }
    });
    report.products += batch.length;
  };

  for await (const p of source.products) {
    const brandId = brands.get(String(p.brand ?? "").toLowerCase());
    const department = departmentOf(p.department) ?? departmentFromLink(p.link);
    if (!brandId || !department || typeof p.price !== "number" || !p.name || !p.link) {
      report.skipped.push(`product ${p.id}: missing or unknown brand, department, price, name or link`);
      continue;
    }
    const category = cut(p.category, 191);
    if (category && !categories.has(category.toLowerCase())) {
      const [r] = await pool.query<ResultSetHeader>(
        "INSERT INTO categories (category_name) VALUES (?) ON DUPLICATE KEY UPDATE category_id = LAST_INSERT_ID(category_id)",
        [category],
      );
      categories.set(category.toLowerCase(), r.insertId);
    }
    const created = p.createdAt ?? p.timestamp ?? p._id?.getTimestamp?.() ?? new Date();
    pending.push({
      ext: String(p.id),
      brandId,
      doc: p,
      created,
      row: [
        String(p.id),
        brandId,
        departments.get(department.toLowerCase()),
        category ? categories.get(category.toLowerCase()) : null,
        cut(p.name, 255),
        p.price,
        p.originalPrice ?? null,
        cut(p.currency, 3) ?? "TRY",
        cut(p.link, 1000),
        cut(p.color, 255),
        p.description || null,
        p.composition || null,
        p.isCampaignHero ? 1 : 0,
        p.available === false ? 0 : 1,
        p.lastSeenAt ?? null,
        created,
        p.updatedAt ?? created,
      ],
    });
    if (pending.length >= BATCH) await flush();
  }
  await flush();

  for await (const u of source.users) {
    await inTransaction(async (c) => {
      const [r] = await c.query<ResultSetHeader>("INSERT INTO users SET ?", {
        user_name: cut(u.name, 255) ?? "",
        user_email: String(u.email).toLowerCase(),
        user_password: u.password || null,
        role: u.role === "admin" ? "admin" : "user",
        auth_provider: u.authProvider === "google" ? "google" : "local",
        google_id: u.googleId || null,
        is_verified: u.isVerified ? 1 : 0,
        verification_token: cut(u.verificationToken, 10),
        verification_expires: u.verificationExpires ?? null,
        price_alert_enabled: u.preferences?.priceAlertEnabled === false ? 0 : 1,
        created_at: u.createdAt ?? new Date(),
      });
      for (const w of u.watchlist ?? []) {
        const productId = productIds.get(String(w.productId));
        if (!productId) {
          report.skipped.push(`watchlist item ${w.productId}: product not in the catalogue`);
          continue;
        }
        const [saved] = await c.query<ResultSetHeader>("INSERT IGNORE INTO watchlists SET ?", {
          user_id: r.insertId,
          product_id: productId,
          tracked_price: w.trackedPrice,
          target_price: w.targetPrice ?? null,
          added_at: w.addedAt ?? new Date(),
        });
        report.watchlist += saved.affectedRows;
      }
    });
    report.users++;
  }

  for await (const run of source.runs) {
    const brandId = brands.get(runBrand(run.brand));
    if (!brandId) {
      report.skipped.push(`run for ${run.brand}: brand not in the catalogue`);
      continue;
    }
    await pool.query("INSERT INTO scraper_runs SET ?", {
      brand_id: brandId,
      status: run.status === "success" ? "success" : "error",
      new_items: run.newItems ?? 0,
      updated_items: run.updatedItems ?? 0,
      error_count: run.errorCount ?? 0,
      duration_ms: run.durationMs ?? null,
      started_at: run.startedAt,
      completed_at: run.completedAt ?? null,
    });
    report.runs++;
  }
  return report;
}

async function main() {
  const { MongoClient } = await import("mongodb");
  const { pool } = await import("../src/db");
  if (!process.env.MONGO_URI) throw new Error("Set MONGO_URI.");
  const mongo = new MongoClient(process.env.MONGO_URI);
  try {
    await mongo.connect();
    await loadSchema(pool);
    const db = mongo.db();
    const report = await copyData(
      {
        products: db.collection("products").find(),
        users: db.collection("users").find(),
        runs: db.collection("scraperruns").find().sort({ startedAt: 1 }),
      },
      pool,
    );
    console.log({ ...report, skipped: report.skipped.length });
    console.log("In MongoDB:", {
      products: await db.collection("products").countDocuments(),
      users: await db.collection("users").countDocuments(),
      runs: await db.collection("scraperruns").countDocuments(),
    });
    report.skipped.slice(0, 20).forEach((line) => console.log("skipped:", line));
  } finally {
    await mongo.close();
    await pool.end();
  }
}

if (process.argv[1]?.endsWith("copyFromMongo.ts")) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
