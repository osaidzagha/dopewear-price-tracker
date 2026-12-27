import { Worker, Job } from "bullmq";
import { redisConnection } from "./queues";
import { pool } from "../db";
import { RowDataPacket } from "mysql2";
import { sendWeeklyDigestEmail } from "../utils/sendEmail";

const DIGEST_TOP_N = 5;

export const weeklyDigestWorker = new Worker(
  "weekly-digest",
  async (job: Job) => {
    console.log("📬 Running weekly digest job...");

    const oneWeekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);

    const [deals] = await pool.query<RowDataPacket[]>(
      `SELECT 
         p.product_name AS name,
         b.brand_name AS brand,
         p.product_link AS link,
         p.product_price AS price,
         p.original_price AS originalPrice,
         p.currency,
         ((p.original_price - p.product_price) / p.original_price * 100) AS drop_pct
       FROM products p
       JOIN brands b ON p.brand_id = b.brand_id
       WHERE p.original_price > p.product_price
         AND p.updated_at >= ?
         AND p.available = 1
       ORDER BY drop_pct DESC
       LIMIT ?`,
      [oneWeekAgo, DIGEST_TOP_N],
    );

    if (deals.length === 0) {
      console.log("📬 No qualifying deals this week — skipping digest.");
      return;
    }

    const [users] = await pool.query<RowDataPacket[]>(
      `SELECT user_email AS email
       FROM users
       WHERE is_verified = 1 AND price_alert_enabled = 1`,
    );

    console.log(`📬 Sending digest to ${users.length} users...`);

    // Send in batches of 50 to avoid overwhelming Brevo
    const BATCH = 50;
    for (let i = 0; i < users.length; i += BATCH) {
      await Promise.all(
        users
          .slice(i, i + BATCH)
          .map((u: any) =>
            sendWeeklyDigestEmail(u.email, deals as any).catch((e) =>
              console.error(`📬 Failed digest for ${u.email}:`, e.message),
            ),
          ),
      );
    }

    console.log(`📬 Weekly digest complete — sent to ${users.length} users.`);
  },
  {
    connection: redisConnection,
    concurrency: 1,
  },
);

weeklyDigestWorker.on("failed", (job, err) => {
  console.error(`📬 [weeklyDigestWorker] Job failed:`, err.message);
});
