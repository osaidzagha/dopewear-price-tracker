import passport from "passport";
import {
  Strategy as GoogleStrategy,
  Profile,
  VerifyCallback,
} from "passport-google-oauth20";
import jwt from "jsonwebtoken";
import { pool } from "../db";
import { RowDataPacket, ResultSetHeader } from "mysql2";

passport.use(
  new GoogleStrategy(
    {
      clientID: process.env.GOOGLE_CLIENT_ID!,
      clientSecret: process.env.GOOGLE_CLIENT_SECRET!,
      callbackURL: `${process.env.API_URL}/api/auth/google/callback`,
    },
    async (
      _accessToken: string,
      _refreshToken: string,
      profile: Profile,
      done: VerifyCallback,
    ) => {
      try {
        const email = profile.emails?.[0]?.value;
        if (!email) return done(new Error("No email from Google"), undefined);

        const [rows] = await pool.query<RowDataPacket[]>(
          `SELECT * FROM users WHERE user_email = ?`,
          [email],
        );
        let user: any = rows[0];
        if (!user) {
          const [insertResult] = await pool.query<ResultSetHeader>(
            `INSERT INTO users (user_name, user_email, user_password, is_verified, auth_provider, google_id)
             VALUES (?, ?, '', 1, 'google', ?)`,
            [profile.displayName, email, profile.id],
          );

          user = {
            user_id: insertResult.insertId,
            user_name: profile.displayName,
            user_email: email,
            role: "user",
            auth_provider: "google",
            google_id: profile.id,
            is_verified: 1,
          };
        } else if (user.auth_provider === "local") {
          return done(null, { __error: "account_exists" } as any);
        } else if (!user.google_id) {
          await pool.query(`UPDATE users SET google_id = ? WHERE user_id = ?`, [
            profile.id,
            user.user_id,
          ]);
          user.google_id = profile.id;
        }

        const token = jwt.sign(
          { id: user.user_id, role: user.role },
          process.env.JWT_SECRET!,
          { expiresIn: "7d" },
        );

        return done(null, {
          id: user.user_id,
          name: user.user_name,
          email: user.user_email,
          role: user.role,
          token,
        } as unknown as Express.User);
      } catch (err) {
        return done(err as Error, undefined);
      }
    },
  ),
);

export default passport;
