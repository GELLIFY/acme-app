import { auth } from "@/server/auth";

/**
 * Sign up a real user and return its id with the signed session cookie, ready for
 * `requestWithCookies`. Call it inside a test: the database is reset after each one.
 * For a test with two users, call it twice with different emails.
 */
export async function signUp(email = "session@example.com") {
  const { headers, response } = await auth.api.signUpEmail({
    body: {
      email,
      name: "Session User",
      password: "a-long-test-password",
    },
    returnHeaders: true,
  });
  const cookie = headers
    .getSetCookie()
    .map((value) => value.split(";")[0] ?? "")
    .find((value) => value.includes("session_token="));
  if (!cookie) throw new Error("Sign up did not set a session cookie");

  const separator = cookie.indexOf("=");
  return {
    userId: response.user.id,
    cookies: { [cookie.slice(0, separator)]: cookie.slice(separator + 1) },
  };
}
