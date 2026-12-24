import { queryOptions, useSuspenseQuery } from "@tanstack/react-query";
import { authClient, orThrow } from "./auth-client";

/**
 * The signed-in session, or null. `auth-client.ts` refreshes it after every
 * call that can change it, so components never have to.
 */
export const sessionQuery = queryOptions({
  queryKey: ["session"],
  queryFn: () => orThrow(authClient.getSession()),
});

/** Undefined when signed out, also for a moment while signing out. */
export function useUser() {
  return useSuspenseQuery(sessionQuery).data?.user;
}
