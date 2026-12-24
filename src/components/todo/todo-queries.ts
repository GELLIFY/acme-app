import { queryOptions } from "@tanstack/react-query";
import { parseResponse } from "hono/client";
import { api } from "@/libs/api-client";

export type TodoFilter = { text?: string; completed?: boolean };

export const todosQuery = ({ text, completed }: TodoFilter) =>
  queryOptions({
    queryKey: ["todos", { text, completed }],
    queryFn: () =>
      parseResponse(
        api.todos.$get({
          query: {
            text,
            completed: completed === undefined ? undefined : `${completed}`,
          },
        }),
      ),
  });
