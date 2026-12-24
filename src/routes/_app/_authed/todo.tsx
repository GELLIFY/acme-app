import { createFileRoute, useRouter } from "@tanstack/react-router";
import { Suspense } from "react";
import { ErrorBoundary } from "react-error-boundary";
import * as z from "zod";
import { ErrorFallback } from "@/components/error-fallback";
import { CreateTodoForm } from "@/components/todo/create-todo-form";
import { TodoFilters } from "@/components/todo/todo-filters";
import { TodoList } from "@/components/todo/todo-list";
import { TodoListLoading } from "@/components/todo/todo-list.loading";
import { todosQuery } from "@/components/todo/todo-queries";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { useScopedI18n } from "@/libs/i18n";
import { queryClient } from "@/libs/query-client";

export const Route = createFileRoute("/_app/_authed/todo")({
  validateSearch: z.object({
    text: z.coerce.string().optional(),
    completed: z.boolean().optional().catch(undefined),
  }),
  loaderDeps: ({ search }) => search,
  // Not awaited: the page shows at once and the list fills in
  loader: ({ deps }) => {
    void queryClient.prefetchQuery(todosQuery(deps));
  },
  component: TodoPage,
});

function TodoPage() {
  const t = useScopedI18n("todo");
  const router = useRouter();
  const filter = Route.useSearch();

  return (
    <div className="mx-auto w-full max-w-md py-10">
      <Card>
        <CardHeader>
          <CardTitle>{t("title")}</CardTitle>
          <CardDescription>{t("subtitle")}</CardDescription>
        </CardHeader>
        <CardContent>
          <CreateTodoForm filter={filter} />
          <TodoFilters
            filter={filter}
            onFilterChange={(next) =>
              router.navigate({ to: "/todo", search: next, replace: true })
            }
          />
          <ErrorBoundary FallbackComponent={ErrorFallback}>
            <Suspense fallback={<TodoListLoading />}>
              <TodoList filter={filter} />
            </Suspense>
          </ErrorBoundary>
        </CardContent>
      </Card>
    </div>
  );
}
