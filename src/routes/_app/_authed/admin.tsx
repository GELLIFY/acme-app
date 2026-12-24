import { createFileRoute, redirect, useRouter } from "@tanstack/react-router";
import * as z from "zod";
import { CreateUserDialog } from "@/components/auth/admin/create-user-dialog";
import { DataTable } from "@/components/auth/admin/data-table";
import { Filters } from "@/components/auth/admin/filters";
import { authClient, orThrow } from "@/libs/auth-client";
import { canManageUsers } from "@/shared/permissions";

export const Route = createFileRoute("/_app/_authed/admin")({
  validateSearch: z.object({ query: z.coerce.string().optional() }),
  beforeLoad: ({ context: { session } }) => {
    if (!canManageUsers(session.user.role)) throw redirect({ to: "/" });
  },
  loaderDeps: ({ search: { query } }) => ({ query }),
  loader: async ({ deps: { query } }) => {
    const { users } = await orThrow(
      authClient.admin.listUsers({
        query: {
          limit: 100,
          sortBy: "createdAt",
          sortDirection: "desc",
          searchField: "name",
          searchOperator: "contains",
          searchValue: query,
        },
      }),
    );
    return users;
  },
  head: () => ({
    meta: [
      { title: "Admin | Acme" },
      {
        name: "description",
        content: "Admin dashboard for managing users, roles, and permissions.",
      },
    ],
  }),
  component: AdminPage,
});

function AdminPage() {
  const router = useRouter();
  const { query } = Route.useSearch();

  return (
    <main className="container mx-auto p-4 space-y-4">
      <header className="flex flex-col gap-1">
        <h2 className="text-2xl font-semibold tracking-tight">Users</h2>
      </header>

      <div className="flex justify-between items-center gap-4">
        <Filters
          query={query ?? ""}
          onQueryChange={(next) =>
            router.navigate({
              to: "/admin",
              search: { query: next || undefined },
              replace: true,
            })
          }
        />
        <CreateUserDialog />
      </div>

      <DataTable data={Route.useLoaderData()} />
    </main>
  );
}
