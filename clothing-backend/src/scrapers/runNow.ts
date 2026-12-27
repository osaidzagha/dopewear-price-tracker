import "dotenv/config";
import { ResultSetHeader, RowDataPacket } from "mysql2";
import { pool } from "../db";
import { redisConnection } from "../queues/queues";
import {
  brandNameForSlug,
  knownBrandSlugs,
  triggerScraper,
} from "./scraperManager";

const runFromTerminal = async () => {
  // e.g. `node runNow.js zara-man`. Without an argument every brand runs.
  const targetBrand = process.argv[2];
  const slugs = targetBrand ? [targetBrand] : knownBrandSlugs();

  for (const slug of slugs) {
    if (!knownBrandSlugs().includes(slug)) {
      console.warn(`⚠️ Unknown brand: ${slug}`);
      continue;
    }

    const [brandRows] = await pool.query<RowDataPacket[]>(
      "SELECT brand_id FROM brands WHERE brand_name = ?",
      [brandNameForSlug(slug)],
    );
    if (!brandRows[0]) {
      throw new Error(`Brand not found for ${slug}. Run db/schema.sql first.`);
    }

    const [run] = await pool.query<ResultSetHeader>(
      "INSERT INTO scraper_runs (brand_id, status, started_at) VALUES (?, 'running', NOW())",
      [brandRows[0].brand_id],
    );
    await triggerScraper(slug, run.insertId.toString(), false);
  }
  console.log("✅ Manual terminal run complete.");
};

runFromTerminal()
  .then(() => 0)
  .catch((err) => {
    console.error("❌ Manual run failed:", err);
    return 1;
  })
  .then(async (code) => {
    await pool.end().catch(() => {});
    redisConnection.disconnect();
    process.exit(code);
  });
