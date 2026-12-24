import { useId } from "react";
import { useScopedI18n } from "@/libs/i18n";
import { Checkbox } from "../ui/checkbox";
import { Label } from "../ui/label";
import type { TodoFilter } from "./todo-queries";

export function TodoFilters({
  filter,
  onFilterChange,
}: {
  filter: TodoFilter;
  onFilterChange: (filter: TodoFilter) => void;
}) {
  const t = useScopedI18n("todo");
  const id = useId();

  return (
    <div className="mb-4 flex flex-col gap-4">
      <div className="flex items-center gap-3">
        <Checkbox
          checked={filter.completed ?? false}
          onCheckedChange={(completed) =>
            onFilterChange({ ...filter, completed: completed || undefined })
          }
          id={id}
        />
        <Label htmlFor={id}>{t("filter")}</Label>
      </div>
    </div>
  );
}
