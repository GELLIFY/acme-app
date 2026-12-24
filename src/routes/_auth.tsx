import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { queryClient } from "@/libs/query-client";
import { sessionQuery } from "@/libs/session";

/** Pages for signed-out users, such as sign-in. */
export const Route = createFileRoute("/_auth")({
  beforeLoad: async ({ location }) => {
    // A reset link also has to work in a browser that is signed in
    if (location.pathname === "/reset-password") return;
    if (await queryClient.fetchQuery(sessionQuery)) throw redirect({ to: "/" });
  },
  component: AuthLayout,
});

function AuthLayout() {
  return (
    <div className="flex h-screen items-center justify-center p-6">
      <div className="w-full max-w-md space-y-8">
        <Outlet />
      </div>
    </div>
  );
}
