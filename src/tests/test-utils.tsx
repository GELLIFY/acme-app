import { type RenderOptions, render } from "@testing-library/react";
import { ThemeProvider } from "next-themes";
import {
  AppRouterContext,
  type AppRouterInstance,
} from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import type React from "react";
import type { ReactElement } from "react";
import { Toaster } from "@/components/ui/sonner";
import { TRPCReactProvider } from "@/libs/trpc/client";
import { I18nProviderClient } from "@/shared/locales/client";

// const url = `http://localhost:3000/api/trpc`;

// const queryClientMocked = new QueryClient({
//   defaultOptions: {
//     queries: { staleTime: Infinity },
//   },
// });

// const trpcClientMocked = createTRPCClient<AppRouter>({
//   links: [httpLink({ transformer: superjson, url })],
// });

// const MockedTRPCProvider = (props: { children: React.ReactNode }) => {
//   return (
//     <QueryClientProvider client={queryClientMocked}>
//       <TRPCProvider
//         trpcClient={trpcClientMocked}
//         queryClient={queryClientMocked}
//       >
//         {props.children}
//       </TRPCProvider>
//     </QueryClientProvider>
//   );
// };

// `useCurrentLocale` reads the locale from the route params
const routeParams = { locale: "it" };

// `useRouter` throws without a router
const noop = () => {};
const router: AppRouterInstance = {
  bfcacheId: "",
  back: noop,
  forward: noop,
  refresh: noop,
  push: noop,
  replace: noop,
  prefetch: noop,
};

const AllTheProviders = ({ children }: { children: React.ReactNode }) => {
  return (
    <AppRouterContext value={router}>
      <PathParamsContext value={routeParams}>
        <TRPCReactProvider>
          <I18nProviderClient locale="it">
            <NuqsTestingAdapter>
              <ThemeProvider
                attribute="class"
                defaultTheme="system"
                enableSystem
                disableTransitionOnChange
              >
                {children}
                <Toaster />
              </ThemeProvider>
            </NuqsTestingAdapter>
          </I18nProviderClient>
        </TRPCReactProvider>
      </PathParamsContext>
    </AppRouterContext>
  );
};

const customRender = (
  ui: ReactElement,
  options?: Omit<RenderOptions, "wrapper">,
) => render(ui, { wrapper: AllTheProviders, ...options });

export * from "@testing-library/react";
export { customRender as render };
