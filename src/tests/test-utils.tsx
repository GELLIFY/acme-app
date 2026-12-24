import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import { type RenderOptions, render } from "@testing-library/react";
import type { ReactElement } from "react";
import { ThemeProvider } from "@/components/theme-provider";
import { Toaster } from "@/components/ui/sonner";
import { I18nProvider, loadMessages } from "@/libs/i18n";
import { queryClient } from "@/libs/query-client";

const messages = await loadMessages("it");

// For `useRouter` and `Link`. It has no pages, so navigating shows nothing.
const router = createRouter({
  routeTree: createRootRoute(),
  history: createMemoryHistory(),
});

const AllTheProviders = ({ children }: { children: React.ReactNode }) => (
  <RouterContextProvider router={router}>
    <QueryClientProvider client={queryClient}>
      <I18nProvider initial={{ locale: "it", messages }}>
        <ThemeProvider>
          {children}
          <Toaster />
        </ThemeProvider>
      </I18nProvider>
    </QueryClientProvider>
  </RouterContextProvider>
);

const customRender = (
  ui: ReactElement,
  options?: Omit<RenderOptions, "wrapper">,
) => render(ui, { wrapper: AllTheProviders, ...options });

export * from "@testing-library/react";
export { customRender as render };
