import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { queryClient } from "@/lib/query";
import { setUnauthorizedHandler } from "@/lib/api";
import { ThemeProvider } from "@/lib/theme";
import { router } from "@/router";
import "./styles.css";

setUnauthorizedHandler(() => {
  const path = window.location.pathname;
  if (!path.startsWith("/login") && !path.startsWith("/setup")) {
    void router.navigate({ to: "/login", search: { redirect: path + window.location.search } });
  }
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ThemeProvider>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </ThemeProvider>
  </StrictMode>,
);
