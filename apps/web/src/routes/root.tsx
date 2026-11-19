import { createRootRouteWithContext, Link, Outlet } from "@tanstack/react-router";
import type { QueryClient } from "@tanstack/react-query";
import { UIProvider } from "@meldgrove/ui/i18n";
import { Toaster } from "@meldgrove/ui/sonner";
import { Button } from "@meldgrove/ui/button";
import { EmptyState } from "@meldgrove/ui/states";
import { common } from "@/i18n/common";
import { LocaleContext, useT } from "@/i18n";
import { pickLocale } from "@crm/shared/locales";

export type RouterContext = { queryClient: QueryClient };

function NotFound() {
  const t = useT(common);
  return (
    <div className="flex min-h-[60vh] items-center justify-center p-6">
      <EmptyState
        title={t("notFound")}
        description={t("notFoundText")}
        action={
          <Button asChild variant="outline">
            <Link to="/">{t("back")}</Link>
          </Button>
        }
      />
    </div>
  );
}

export const rootRoute = createRootRouteWithContext<RouterContext>()({
  // Signed-out pages use the browser's language; the signed-in app overrides
  // it with the person's preference (AppLayout).
  component: () => {
    const locale = pickLocale(navigator.language);
    return (
      <LocaleContext.Provider value={locale}>
        <UIProvider locale={locale}>
          <Outlet />
          {/* Above the sticky save bars of forms, so a toast never covers Save or Cancel. */}
          <Toaster richColors closeButton offset={{ bottom: 80 }} mobileOffset={{ bottom: 80 }} />
        </UIProvider>
      </LocaleContext.Provider>
    );
  },
  notFoundComponent: NotFound,
});
