import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { parseResponse } from "hono/client";
import { Controller, useForm } from "react-hook-form";
import type * as z from "zod";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api } from "@/libs/api-client";
import { browserLogger } from "@/libs/browser-logger";
import { useScopedI18n } from "@/libs/i18n";
import { createTodoSchema } from "@/shared/validators/todo.schema";
import { Field, FieldError } from "../ui/field";
import { Spinner } from "../ui/spinner";
import { type TodoFilter, todosQuery } from "./todo-queries";

export function CreateTodoForm({ filter }: { filter: TodoFilter }) {
  const t = useScopedI18n("todo");

  // 1. Define your form.
  const form = useForm<z.infer<typeof createTodoSchema>>({
    resolver: zodResolver(createTodoSchema),
    defaultValues: { text: "" },
  });

  // 2. Define a submit handler.
  function onSubmit(values: z.infer<typeof createTodoSchema>) {
    // Do something with the form values.
    // ✅ This will be type-safe and validated.
    browserLogger.info("Creating todo", values);
    createMutation.mutate(values);
  }

  const queryClient = useQueryClient();
  const { queryKey } = todosQuery(filter);

  const createMutation = useMutation({
    mutationFn: (json: z.infer<typeof createTodoSchema>) =>
      parseResponse(api.todos.$post({ json })),
    onMutate: async (variables) => {
      // Cancel any outgoing refetches (so they don't overwrite our optimistic update)
      await queryClient.cancelQueries({
        queryKey,
      });

      // Snapshot the previous value
      const previousData = queryClient.getQueryData(queryKey);

      // Optimistically update the cache
      queryClient.setQueryData(queryKey, (old) => {
        if (!old) return old;

        return [
          ...old,
          {
            id: "placeholder_id", // better to make this unique
            completed: false,
            text: variables.text,
          },
        ];
      });

      // Return a context object with the snapshotted value
      return { previousData };
    },
    onError: (_, __, context) => {
      // If the mutation fails, use the context returned from onMutate to roll back
      if (context?.previousData) {
        queryClient.setQueryData(queryKey, context.previousData);
      }
    },
    onSettled: () => {
      // Always refetch after error or success to ensure we have the latest data
      void queryClient.invalidateQueries({
        queryKey,
      });

      form.reset();
    },
  });

  return (
    <form
      className="mb-6 flex items-center space-x-2"
      onSubmit={form.handleSubmit(onSubmit)}
    >
      <Controller
        name="text"
        control={form.control}
        render={({ field, fieldState }) => (
          <Field data-invalid={fieldState.invalid}>
            <Input
              {...field}
              aria-invalid={fieldState.invalid}
              placeholder={t("placeholder")}
              autoComplete="off"
            />
            {fieldState.invalid && <FieldError errors={[fieldState.error]} />}
          </Field>
        )}
      />
      <Button type="submit" disabled={createMutation.isPending}>
        {createMutation.isPending ? <Spinner /> : t("add")}
      </Button>
    </form>
  );
}
