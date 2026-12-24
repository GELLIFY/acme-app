import { createFileRoute, redirect } from "@tanstack/react-router";

/**
 * Sends signed-out users to the sign-in page. This is for convenience, not
 * security: the API checks the session again on every request.
 */
export const Route = createFileRoute("/_app/_authed")({
  beforeLoad: ({ context: { session }, location }) => {
    if (!session) {
      throw redirect({
        to: "/sign-in",
        search: { return_to: location.href.slice(1) },
      });
    }
    return { session };
  },
});
