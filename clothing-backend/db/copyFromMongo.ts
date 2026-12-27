/**
 * Copies the live MongoDB data into MySQL. MongoDB is only read, never changed.
 *
 *   MONGO_URI=... MYSQL_HOST=... MYSQL_PORT=... MYSQL_USER=... MYSQL_PASSWORD=... MYSQL_DATABASE=... \
 *     npx tsx db/copyFromMongo.ts
 *
 * Load db/schema.sql first. Stops if the products table already has rows.
 */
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

  for await (const p of source.products) {
    const brandId = brands.get(String(p.brand ?? "").toLowerCase());
    const department = departmentOf(p.department);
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
    await inTransaction(async (c) => {
      const [r] = await c.query<ResultSetHeader>("INSERT INTO products SET ?", {
        brand_ext_id: String(p.id),
        brand_id: brandId,
        department_id: departments.get(department.toLowerCase()),
        category_id: category ? categories.get(category.toLowerCase()) : null,
        product_name: cut(p.name, 255),
        product_price: p.price,
        original_price: p.originalPrice ?? null,
        currency: cut(p.currency, 3) ?? "TRY",
        product_link: cut(p.link, 1000),
        product_color: cut(p.color, 255),
        product_description: p.description || null,
        product_composition: p.composition || null,
        is_campaign_hero: p.isCampaignHero ? 1 : 0,
        available: p.available === false ? 0 : 1,
        last_seen_at: p.lastSeenAt ?? null,
        created_at: created,
        updated_at: p.updatedAt ?? created,
      });
      const id = r.insertId;
      const children: [string, string, any[][]][] = [
        ["images", "image_url", urls(p.images).map((u) => [id, u])],
        ["videos", "video_url", urls(p.videos).map((u) => [id, u])],
        ["sizes", "size_label", (p.sizes ?? []).filter(Boolean).map((s: string) => [id, cut(s, 100)])],
        [
          "price_history",
          "price_value, recorded_at",
          (p.priceHistory ?? [])
            .filter((h: any) => typeof h?.price === "number")
            .map((h: any) => [id, h.price, h.date ?? created]),
        ],
      ];
      for (const [table, columns, rows] of children) {
        if (rows.length) await c.query(`INSERT INTO ${table} (product_id, ${columns}) VALUES ?`, [rows]);
      }
      productIds.set(String(p.id), id);
    });
    report.products++;
  }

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
    const brandId = brands.get(String(run.brand ?? "").toLowerCase());
    if (!brandId) continue;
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
