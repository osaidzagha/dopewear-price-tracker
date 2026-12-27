import mysql from "mysql2/promise";
import { env } from "process";
export const pool = mysql.createPool({
  host: env.MYSQL_HOST,
  port: Number(env.MYSQL_PORT),
  user: env.MYSQL_USER,
  password: env.MYSQL_PASSWORD,
  database: env.MYSQL_DATABASE,
  // Return DECIMAL prices as numbers, as the frontend expects
  decimalNumbers: true,
  // Store and read timestamps as UTC wherever the code runs
  timezone: "Z",
});
