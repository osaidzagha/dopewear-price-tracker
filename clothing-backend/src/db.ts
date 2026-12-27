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
      ...(env.MYSQL_SSL === "true" && { ssl: { minVersion: "TLSv1.2", verifyIdentity: true } }),
    };
  }
  const url = new URL(env.MYSQL_URL.trim());
  return {
    host: url.hostname,
    port: Number(url.port) || 3306,
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: decodeURIComponent(url.pathname.slice(1)),
    ssl: { minVersion: "TLSv1.2", verifyIdentity: true },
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
  // New connections are the slow and fragile part of a hosted database, so keep
  // a few open and close them before the server drops them for being idle
  enableKeepAlive: true,
  connectionLimit: 6,
  idleTimeout: 240000,
  connectTimeout: 6000,
});

// NOW() and CURRENT_TIMESTAMP follow the session time zone, so pin it to UTC too
pool.on("connection", (conn) => {
  conn.query("SET time_zone = '+00:00'");
});

// The hosted database sometimes drops a connection without closing it, and the
// query on it would wait for minutes. Give up early, discard the connection and
// repeat reads. A write is only repeated when the connection was never made.
const READ_TIMEOUTS_MS = [2500, 2500, 10000];
const WRITE_TIMEOUT_MS = 10000;
const CONNECT_ATTEMPTS = 3;

const connect = async () => {
  for (let attempt = 1; ; attempt++) {
    try {
      return await pool.getConnection();
    } catch (err) {
      const timedOut = (err as { code?: string }).code === "ETIMEDOUT";
      if (!timedOut || attempt === CONNECT_ATTEMPTS) throw err;
    }
  }
};

const runOnce = async (sql: string, values: unknown, timeoutMs: number) => {
  const conn = await connect();
  let timer: NodeJS.Timeout | undefined;
  try {
    const result = await Promise.race([
      conn.query(sql, values as any[]),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(Object.assign(new Error("Database query timed out"), { fatal: true })),
          timeoutMs,
        );
      }),
    ]);
    conn.release();
    return result;
  } catch (err) {
    if ((err as { fatal?: boolean }).fatal) conn.destroy();
    else conn.release();
    throw err;
  } finally {
    clearTimeout(timer);
  }
};

pool.query = (async (sql: string, values?: unknown) => {
  if (!/^\s*SELECT\b/i.test(sql)) return runOnce(sql, values, WRITE_TIMEOUT_MS);
  for (let attempt = 0; ; attempt++) {
    try {
      return await runOnce(sql, values, READ_TIMEOUTS_MS[attempt]!);
    } catch (err) {
      const lostConnection = (err as { fatal?: boolean }).fatal;
      if (!lostConnection || attempt === READ_TIMEOUTS_MS.length - 1) throw err;
    }
  }
}) as typeof pool.query;
