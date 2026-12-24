import { QueryClientProvider } from "@tanstack/react-query";
import { ReactQueryDevtools } from "@tanstack/react-query-devtools";
import {
  createRootRoute,
  type ErrorComponentProps,
  HeadContent,
  Link,
  Outlet,
} from "@tanstack/react-router";
import { useEffect } from "react";
import { ImpersonationIndicator } from "@/components/auth/admin/impersonation-indicator";
import { ErrorFallback } from "@/components/error-fallback";
import { ThemeProvider } from "@/components/theme-provider";
import { Button } from "@/components/ui/button";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useScopedI18n } from "@/libs/i18n";
import { queryClient } from "@/libs/query-client";
import { reportErrorStackTrace } from "@/libs/report-error-stack-trace";

export const Route = createRootRoute({
  head: () => ({ meta: [{ title: "Create GELLIFY App" }] }),
  component: RootLayout,
  errorComponent: RootError,
  notFoundComponent: NotFound,
});

function RootLayout() {
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <TooltipProvider>
          <HeadContent />
          <Outlet />
          <Toaster />
          <ImpersonationIndicator />
        </TooltipProvider>
      </ThemeProvider>
      {process.env.NODE_ENV === "development" && (
        <ReactQueryDevtools initialIsOpen={false} />
      )}
    </QueryClientProvider>
  );
}

function RootError({ error }: ErrorComponentProps) {
  useEffect(() => {
    reportErrorStackTrace(
      error instanceof Error ? error : new Error(String(error)),
    );
  }, [error]);

  return (
    <main className="h-screen">
      <ErrorFallback />
    </main>
  );
}

function NotFound() {
  const t = useScopedI18n("common");

  return (
    <main className="flex h-screen flex-col items-center justify-center gap-4">
      <h1>{t("not_found")}</h1>
      <Button
        nativeButton={false}
        variant="outline"
        render={<Link to="/">{t("home")}</Link>}
      />
    </main>
  );
}
