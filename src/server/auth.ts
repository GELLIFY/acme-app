import { apiKey } from "@better-auth/api-key";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { passkey } from "@better-auth/passkey";
import { betterAuth } from "better-auth/minimal";
import { lastLoginMethod, openAPI } from "better-auth/plugins";
import type { Statements } from "better-auth/plugins/access";
import { admin } from "better-auth/plugins/admin";
import { twoFactor } from "better-auth/plugins/two-factor";
import { ac, adminRole, userRole } from "@/shared/permissions";
import { db } from "./db";
import { schema } from "./db/schema";
import {
  sendChangeEmailConfirmationEmail,
  sendDeleteAccountVerificationEmail,
  sendEmailVerificationEmail,
  sendResetPasswordEmail,
} from "./services/email-service";

export const auth = betterAuth({
  appName: "Acme App",
  advanced: {
    database: {
      generateId: "uuid",
      joins: true,
    },
  },
  rateLimit: {
    // Every page asks for it, and it only reads. Behind a proxy that hides the
    // visitor's address, all users together would share one limit.
    customRules: { "/get-session": false },
  },
  database: drizzleAdapter(db, {
    provider: "pg",
    schema,
  }),
  emailAndPassword: {
    enabled: true,
    requireEmailVerification: false,
    revokeSessionsOnPasswordReset: true,
    sendResetPassword: async ({ url, user }) => {
      await sendResetPasswordEmail({ url, user });
    },
  },
  // session: {
  //   cookieCache: {
  //     enabled: true,
  //     maxAge: 5 * 60, // 5 min
  //   },
  // },
  user: {
    changeEmail: {
      enabled: true,
      sendChangeEmailConfirmation: async ({ newEmail, url, user }) => {
        await sendChangeEmailConfirmationEmail({ newEmail, url, user });
      },
    },
    deleteUser: {
      enabled: true,
      sendDeleteAccountVerification: async ({ user, url }) => {
        await sendDeleteAccountVerificationEmail({ user, url });
      },
    },
  },
  emailVerification: {
    sendVerificationEmail: async ({ user, url }) => {
      await sendEmailVerificationEmail({ user, url });
    },
  },
  plugins: [
    admin({
      ac,
      roles: {
        admin: adminRole,
        user: userRole,
      },
    }),
    apiKey({
      permissions: {
        defaultPermissions: async (_referenceId) => {
          // Fetch user role or other data to determine permissions
          const permissions: Statements = {
            todo: ["create"],
          };

          return {
            ...permissions,
          };
        },
      },
    }),
    lastLoginMethod(),
    passkey(),
    twoFactor({
      issuer: "Acme App",
    }),
    openAPI({ disableDefaultReference: true }),
  ],
});

export type Session = typeof auth.$Infer.Session;
export type User = typeof auth.$Infer.Session.user;
