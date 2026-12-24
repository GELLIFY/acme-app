import { apiKeyClient } from "@better-auth/api-key/client";
import { passkeyClient } from "@better-auth/passkey/client";
import {
  adminClient,
  inferAdditionalFields,
  lastLoginMethodClient,
  twoFactorClient,
} from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";
import type { auth } from "@/server/auth";
import { ac, adminRole, userRole } from "@/shared/permissions";
import { queryClient } from "./query-client";

export const authClient = createAuthClient({
  /** The base URL of the server (optional if you're using the same domain) */
  // baseURL: "http://localhost:3000"
  plugins: [
    adminClient({
      ac,
      roles: {
        admin: adminRole,
        user: userRole,
      },
    }),
    apiKeyClient(),
    lastLoginMethodClient(),
    passkeyClient(),
    twoFactorClient({
      onTwoFactorRedirect() {
        window.location.href = "/2fa";
      },
    }),
    inferAdditionalFields<typeof auth>(),
  ],
  fetchOptions: {
    headers: {
      "x-request-id": crypto.randomUUID(),
    },
    // Signing in or out, a new name, 2FA… all change the session. Marking it stale
    // here, before the caller gets the response, means that a redirect right after
    // already sees the new one.
    customFetchImpl: async (input, init) => {
      const response = await fetch(input, init);
      if (response.ok && init?.method && init.method !== "GET") {
        void queryClient.invalidateQueries({ queryKey: ["session"] });
      }
      return response;
    },
  },
});

/** For loaders and mutations, which expect a failed call to throw. */
export async function orThrow<R extends { data: unknown; error: unknown }>(
  call: Promise<R>,
) {
  const { data, error } = await call;
  if (error) {
    const { message, statusText } = error as Partial<Response & Error>;
    throw new Error(message || statusText || "Something went wrong");
  }
  return data as Extract<R, { error: null }>["data"];
}
