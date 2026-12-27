import "dotenv/config";
import { RowDataPacket } from "mysql2";
import { pool } from "../db";

const checkDatabase = async () => {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT b.brand_name AS brand, COUNT(p.product_id) AS products,
            MAX(p.last_seen_at) AS last_seen
     FROM brands b LEFT JOIN products p ON p.brand_id = b.brand_id
     GROUP BY b.brand_id, b.brand_name`,
  );
  console.table(rows);
};

checkDatabase()
  .catch((err) => {
    console.error("❌ Error checking DB:", err);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
