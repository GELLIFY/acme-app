import { useQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { UserXIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { authClient } from "@/libs/auth-client";
import { useScopedI18n } from "@/libs/i18n";
import { sessionQuery } from "@/libs/session";

export function ImpersonationIndicator() {
  const router = useRouter();
  const t = useScopedI18n("admin");
  const { data: session } = useQuery(sessionQuery);

  if (session?.session.impersonatedBy == null) return null;

  return (
    <div className="fixed bottom-4 left-4 z-50 motion-reduce:transition-none motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-2 motion-safe:duration-200">
      <Button
        onClick={() =>
          authClient.admin.stopImpersonating(undefined, {
            onSuccess: () => {
              void router.navigate({ to: "/admin" });
            },
          })
        }
        variant="destructive"
        size="icon"
        aria-label={t("stop_impersonating")}
      >
        <UserXIcon className="size-4" />
      </Button>
    </div>
  );
}
