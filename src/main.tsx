import "./libs/error-tracking";
import "./globals.css";

import { createRouter, RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { detectLocale, I18nProvider, loadMessages } from "./libs/i18n";
import { queryClient } from "./libs/query-client";
import { sessionQuery } from "./libs/session";
import { routeTree } from "./routeTree.gen";

// Every page needs the session: ask for it while the rest is still loading
void queryClient.prefetchQuery(sessionQuery);

// Before the router, because it can change the address
const locale = detectLocale();
const messages = await loadMessages(locale);

const router = createRouter({
  routeTree,
  defaultPreload: "intent",
  scrollRestoration: true,
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("index.html has no #root");

createRoot(root).render(
  <StrictMode>
    <I18nProvider initial={{ locale, messages }}>
      <RouterProvider router={router} />
    </I18nProvider>
  </StrictMode>,
);
