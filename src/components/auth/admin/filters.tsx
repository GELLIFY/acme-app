import { SearchIcon } from "lucide-react";
import { useEffect, useRef, useState, useTransition } from "react";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import { Spinner } from "@/components/ui/spinner";

export function Filters({
  query,
  onQueryChange,
}: {
  query: string;
  onQueryChange: (query: string) => Promise<void>;
}) {
  const [isPending, startTransition] = useTransition();
  const [value, setValue] = useState(query);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const sent = useRef(query);

  useEffect(() => () => clearTimeout(timer.current), []);

  // The address can also change from outside, with a link or the back button
  useEffect(() => {
    if (query === sent.current) return;
    clearTimeout(timer.current);
    sent.current = query;
    setValue(query);
  }, [query]);

  return (
    <div className="grid w-full max-w-sm gap-6">
      <InputGroup>
        <InputGroupInput
          placeholder="Search..."
          value={value}
          onChange={(e) => {
            const next = e.target.value;
            setValue(next);
            clearTimeout(timer.current);
            timer.current = setTimeout(
              () => {
                sent.current = next;
                startTransition(() => onQueryChange(next));
              },
              next ? 250 : 0,
            );
          }}
        />
        <InputGroupAddon>
          <SearchIcon />
        </InputGroupAddon>
        <InputGroupAddon align="inline-end">
          {isPending ? <Spinner /> : ""}
        </InputGroupAddon>
      </InputGroup>
    </div>
  );
}
