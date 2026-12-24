import { queryOptions, useSuspenseQuery } from "@tanstack/react-query";
import { authClient, orThrow } from "./auth-client";
import { queryClient } from "./query-client";

const queryKey = ["session"];

/**
 * The signed-in session, or null. `auth-client.ts` refreshes it after every
 * call that can change it, so components never have to.
 */
export const sessionQuery = queryOptions({
  queryKey,
  queryFn: async () => {
    const session = await orThrow(authClient.getSession());
    const previous = queryClient.getQueryData<typeof session>(queryKey);
    if (previous && previous.user.id !== session?.user.id) forgetUser();
    return session;
  },
});

const onForget = new Set<() => void>();

/** One user must never see what another left behind in the same tab. */
function forgetUser() {
  queryClient.removeQueries({
    predicate: (query) => query.queryKey[0] !== queryKey[0],
  });
  for (const callback of onForget) callback();
}

/** For other places that keep a user's data. */
export function whenUserChanges(callback: () => void) {
  onForget.add(callback);
}

/** Undefined when signed out, also for a moment while signing out. */
export function useUser() {
  return useSuspenseQuery(sessionQuery).data?.user;
}
