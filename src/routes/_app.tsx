import { createFileRoute, Outlet } from "@tanstack/react-router";
import Navbar from "@/components/navbar-components/navbar";
import { queryClient } from "@/libs/query-client";
import { sessionQuery, useUser } from "@/libs/session";

/** Pages with the navigation bar, for everyone. Signed-in pages go in `_authed`. */
export const Route = createFileRoute("/_app")({
  beforeLoad: async () => ({
    session: await queryClient.fetchQuery(sessionQuery),
  }),
  component: AppLayout,
});

function AppLayout() {
  return (
    <div>
      <Navbar user={useUser()} />
      <Outlet />
    </div>
  );
}
