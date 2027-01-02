import { expect, test } from "bun:test";
import { signUp } from "../tests/sign-up";
import { auth } from "./auth";

test("Rule: Only the right password lets you in.", async () => {
  const email = "password@example.com";
  const { userId } = await signUp(email);
  const signIn = (password: string) =>
    auth.api.signInEmail({ body: { email, password } });

  // The password that signUp gives every user
  expect(await signIn("a-long-test-password")).toMatchObject({
    user: { id: userId },
  });
  await expect(signIn("a-long-test-passwort")).rejects.toMatchObject({
    body: { code: "INVALID_EMAIL_OR_PASSWORD" },
  });
});
