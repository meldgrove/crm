import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { signingOut } from "@/lib/iam";
import { queryClient } from "@/lib/query";
import { setUnauthorizedHandler } from "@/lib/api";
import { reportCaughtError, startErrorReporting } from "@/lib/error-reporting";
import { ThemeProvider } from "@/lib/theme";
import { holdEndedSession } from "@/lib/unsaved";
import { router } from "@/router";

void startErrorReporting(() => router.state.matches.at(-1)?.fullPath);

setUnauthorizedHandler(() => {
  // With unsaved text the page stays and asks to sign in again (UnsavedGuard).
  if (signingOut || holdEndedSession()) return;
  const path = window.location.pathname;
  if (!path.startsWith("/login") && !path.startsWith("/setup")) {
    void router.navigate({
      to: "/login",
      search: { redirect: path + window.location.search + window.location.hash },
    });
  }
});

// Fetch the code of the page to show now, next to the session, not after it.
const [firstRoutes] = router.getMatchedRoutes(router.latestLocation.pathname);
for (const route of firstRoutes) {
  void router.loadRouteChunk(route);
}

createRoot(document.getElementById("root")!, {
  // Errors that an error screen caught never reach window.onerror. Log them as
  // React does by default, and report them.
  onCaughtError: (error) => {
    console.error(error); // eslint-disable-line no-console
    reportCaughtError(error);
  },
}).render(
  <StrictMode>
    <ThemeProvider>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </ThemeProvider>
  </StrictMode>,
);
