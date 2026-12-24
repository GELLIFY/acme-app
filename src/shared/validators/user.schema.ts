import { z } from "@hono/zod-openapi";

export const changePasswordSchema = z
  .object({
    currentPassword: z
      .string() // check if it is string type
      .min(8, { message: "Password must be at least 8 characters long" }) // checks for character length
      .max(128, { message: "Password must be at most 128 characters long" }),
    newPassword: z
      .string()
      .min(8, { message: "Password must be at least 8 characters long" })
      .max(128, { message: "Password must be at most 128 characters long" }),
    revokeOtherSessions: z.boolean(),
  })
  .refine((data) => data.currentPassword !== data.newPassword, {
    message: "Passwords cannot match",
    path: ["newPassword"],
  });

export const twoFactorSchema = z.object({
  password: z
    .string()
    .min(8, { message: "Password must be at least 8 characters long" }) // checks for character length
    .max(128, { message: "Password must be at most 128 characters long" }),
});

export const verifyTotpSchema = z.object({
  code: z.string().min(6, {
    message: "Your one-time password must be 6 characters.",
  }),
  trustDevice: z.boolean(),
});
