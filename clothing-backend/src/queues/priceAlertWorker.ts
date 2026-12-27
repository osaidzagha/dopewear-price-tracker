import { Worker, Job } from "bullmq";
import {
  redisConnection,
  AlertQueuePayload,
  CheckPriceDropsJobData,
} from "./queues";
import { pool } from "../db";
import { RowDataPacket } from "mysql2";
import { sendPriceAlertEmail } from "../utils/sendEmail";

async function processPriceAlerts(
  job: Job<CheckPriceDropsJobData>,
): Promise<{ alertsSent: number; failed: number }> {
  const { brandName } = job.data;
  console.log(`🔔 [PriceAlertWorker] Processing drops for ${brandName}...`);

  const [drops] = await pool.query<RowDataPacket[]>(
    `SELECT 
       u.user_email, p.product_id, p.product_name, p.product_link, p.currency,
       p.product_price AS new_price, w.tracked_price AS old_price
     FROM watchlists w
     JOIN users u ON w.user_id = u.user_id
     JOIN products p ON w.product_id = p.product_id
     JOIN brands b ON p.brand_id = b.brand_id
     WHERE b.brand_name = ?
       AND u.price_alert_enabled = 1
       AND p.product_price < w.tracked_price`,
    [brandName],
  );

  if (drops.length === 0) {
    console.log(`ℹ️  [PriceAlertWorker] No price drops for ${brandName}.`);
    return { alertsSent: 0, failed: 0 };
  }

  console.log(
    `📉 [PriceAlertWorker] ${drops.length} price drop alert(s) to send for ${brandName}.`,
  );

  const emailTasks = drops.map((drop) => async () => {
    await sendPriceAlertEmail(
      drop.user_email,
      drop.product_name,
      drop.product_link,
      Number(drop.old_price),
      Number(drop.new_price),
      drop.currency,
    );

    await pool.query(
      `UPDATE watchlists SET tracked_price = ? WHERE user_id = (SELECT user_id FROM users WHERE user_email = ?) AND product_id = ?`,
      [drop.new_price, drop.user_email, drop.product_id],
    );
  });

  let sent = 0;
  let failed = 0;
  const BATCH_SIZE = 50;

  for (let i = 0; i < emailTasks.length; i += BATCH_SIZE) {
    const batch = emailTasks.slice(i, i + BATCH_SIZE);
    const results = await Promise.allSettled(batch.map((task) => task()));

    sent += results.filter((r) => r.status === "fulfilled").length;
    failed += results.filter((r) => r.status === "rejected").length;

    if (i + BATCH_SIZE < emailTasks.length) {
      await new Promise((r) => setTimeout(r, 1000));
    }
  }

  if (failed > 0) {
    console.warn(
      `⚠️  [PriceAlertWorker] ${failed} email(s) failed to send for ${brandName}.`,
    );
  }

  console.log(
    `✅ [PriceAlertWorker] ${sent} alert(s) dispatched for ${brandName}.`,
  );
  return { alertsSent: sent, failed };
}

// ─── The Worker Router ────────────────────────────────────────────────────────
export const priceAlertWorker = new Worker<AlertQueuePayload>(
  "price-alerts",
  async (job): Promise<{ alertsSent: number; failed: number }> => {
    // Route 1: The Scraper Drop Check
    if (job.name === "check-price-drops") {
      return await processPriceAlerts(job as Job<CheckPriceDropsJobData>);
    }

    // Route 2: Single Email Fallback
    if (job.name === "price-alert") {
      return { alertsSent: 1, failed: 0 };
    }

    throw new Error(`Unknown job name: ${job.name}`);
  },
  {
    connection: redisConnection,
    concurrency: 1,
    // 👇 ADD THESE TWO LINES TO STOP THE REDIS DRAIN 👇
    drainDelay: 60000, // Tell the worker to sleep for 60 seconds when the queue is empty
    stalledInterval: 300000, // Tell the worker to only check for crashed jobs every 5 minutes
  },
);

// ─── Worker Lifecycle Hooks ───────────────────────────────────────────────────
priceAlertWorker.on("completed", (job, result) => {
  console.log(
    `🔔 [PriceAlertWorker] Job ${job.id} complete — ${result?.alertsSent || 0} sent, ${result?.failed || 0} failed.`,
  );
});

priceAlertWorker.on("failed", (job, err) => {
  console.error(`❌ [PriceAlertWorker] Job ${job?.id} failed: ${err.message}`);
});

priceAlertWorker.on("error", (err) => {
  console.error(`❌ [PriceAlertWorker] Worker error:`, err.message);
});
