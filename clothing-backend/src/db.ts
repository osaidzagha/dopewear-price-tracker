import mysql, { PoolOptions } from "mysql2/promise";
import { env } from "process";

// Use the separate MYSQL_* values, or a single MYSQL_URL.
// Hosted databases need verified TLS: MYSQL_URL always uses it, and
// MYSQL_SSL=true turns it on for the separate values.
const connection = (): PoolOptions => {
  if (!env.MYSQL_URL) {
    return {
      host: env.MYSQL_HOST,
      port: Number(env.MYSQL_PORT) || 3306,
      user: env.MYSQL_USER,
      password: env.MYSQL_PASSWORD,
      database: env.MYSQL_DATABASE,
      ...(env.MYSQL_SSL === "true" && { ssl: { minVersion: "TLSv1.2" } }),
    };
  }
  const url = new URL(env.MYSQL_URL.trim());
  return {
    host: url.hostname,
    port: Number(url.port) || 3306,
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: decodeURIComponent(url.pathname.slice(1)),
    ssl: { minVersion: "TLSv1.2" },
  };
};

export const pool = mysql.createPool({
  ...connection(),
  // Return DECIMAL prices as numbers, as the frontend expects
  decimalNumbers: true,
  // Return TINYINT(1) flags as true or false, as the frontend expects
  typeCast: (field, next) => {
    if (field.type !== "TINY" || field.length !== 1) return next();
    const value = field.string();
    return value === null ? null : value === "1";
  },
  // Store and read timestamps as UTC wherever the code runs
  timezone: "Z",
  // Hosted databases drop idle connections
  enableKeepAlive: true,
  maxIdle: 2,
  idleTimeout: 60000,
});

// NOW() and CURRENT_TIMESTAMP follow the session time zone, so pin it to UTC too
pool.on("connection", (conn) => {
  conn.query("SET time_zone = '+00:00'");
});
