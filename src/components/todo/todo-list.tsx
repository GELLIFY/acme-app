import {
  useMutation,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import { Trash2Icon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { parseResponse } from "hono/client";
import { api } from "@/libs/api-client";
import { useScopedI18n } from "@/libs/i18n";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { type TodoFilter, todosQuery } from "./todo-queries";

export function TodoList({ filter }: { filter: TodoFilter }) {
  const t = useScopedI18n("todo");

  const queryClient = useQueryClient();
  const { queryKey } = todosQuery(filter);
  const { data } = useSuspenseQuery(todosQuery(filter));
  const [exitingIds, setExitingIds] = useState<Record<string, boolean>>({});
  const deleteTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>(
    {},
  );

  useEffect(() => {
    return () => {
      for (const timer of Object.values(deleteTimers.current)) {
        clearTimeout(timer);
      }
    };
  }, []);

  const toggleMutation = useMutation({
    mutationFn: ({ id, ...json }: { id: string; completed: boolean }) =>
      parseResponse(api.todos[":id"].$patch({ param: { id }, json })),
    // Every filter, because the todo can be in more than one
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["todos"] });
    },
    onError: ({ message }) => {
      toast.error(message);
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (param: { id: string }) =>
      parseResponse(api.todos[":id"].$delete({ param })),
    onMutate: async ({ id }) => {
      await queryClient.cancelQueries({
        queryKey,
      });

      const previousData = queryClient.getQueryData(queryKey);

      queryClient.setQueryData(queryKey, (old) =>
        old?.filter((todo) => todo.id !== id),
      );

      return { previousData };
    },
    // Every filter, because the todo can be in more than one
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["todos"] });
    },
    onError: ({ message }, _variables, context) => {
      if (context?.previousData) {
        queryClient.setQueryData(queryKey, context.previousData);
      }

      toast.error(message);
    },
    onSettled: (_data, _error, variables) => {
      if (variables?.id) {
        setExitingIds((current) => {
          const nextExitingIds = { ...current };
          delete nextExitingIds[variables.id];
          return nextExitingIds;
        });
      }
    },
  });

  const handleDelete = (id: string) => {
    if (exitingIds[id]) return;

    setExitingIds((current) => ({ ...current, [id]: true }));

    deleteTimers.current[id] = setTimeout(() => {
      delete deleteTimers.current[id];
      deleteMutation.mutate({ id });
    }, 180);
  };

  return (
    <div className="flex flex-col gap-4">
      <ul className="space-y-2">
        {data?.map((todo) => (
          <li
            key={todo.id}
            className={`overflow-hidden rounded-md border transition-[opacity,transform,max-height,margin,padding] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none ${
              exitingIds[todo.id]
                ? "max-h-0 translate-y-2 opacity-0 py-0"
                : "max-h-16 translate-y-0 opacity-100 starting:translate-y-2 starting:opacity-0"
            }`}
          >
            <div className="flex items-center justify-between p-2">
              <div className="flex items-center space-x-2">
                <Checkbox
                  checked={todo.completed}
                  onCheckedChange={() =>
                    toggleMutation.mutate({
                      id: todo.id,
                      completed: !todo.completed,
                    })
                  }
                  id={`todo-${todo.id}`}
                />
                <label
                  htmlFor={`todo-${todo.id}`}
                  className={`transition-colors duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none ${
                    todo.completed
                      ? "text-muted-foreground line-through"
                      : "text-foreground"
                  }`}
                >
                  {todo.text}
                </label>
              </div>
              <Button
                variant="ghost"
                size="icon"
                onClick={() => handleDelete(todo.id)}
                aria-label="Delete todo"
              >
                <Trash2Icon className="h-4 w-4" />
              </Button>
            </div>
          </li>
        ))}
      </ul>
      <span className="text-right text-muted-foreground">
        {t("items", { count: data.length })}
      </span>
    </div>
  );
}
