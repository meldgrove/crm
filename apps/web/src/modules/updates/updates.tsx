import type { ReactNode } from "react";
import { UpdateButton, UpdatesProvider } from "@meldgrove/ui/updates";
import { DATE_LOCALE } from "@crm/shared/format";
import { useHasRole, useMe } from "@/hooks/use-me";
import { apiUrl, sessionEnded } from "@/lib/api";

/** The deployment guide's section for admins without an update service. */
const DEPLOYMENT_GUIDE = "https://github.com/meldgrove/crm/blob/main/docs/deployment.md#automatic-updates";

/**
 * Admins: the update status that the header button and Admin → Settings
 * share (polling, installing, following the restart). Everyone else gets 404
 * from the routes, so nothing asks for them.
 */
export function AdminUpdates({ children }: { children: ReactNode }) {
  const me = useMe();
  if (!useHasRole("admin")) return children;
  return (
    <UpdatesProvider
      appName="Meldgrove CRM"
      // The Compose project of a server set up as in docs/deployment.md (/srv/crm).
      project="crm"
      url={apiUrl("/updates")}
      guideUrl={DEPLOYMENT_GUIDE}
      // Dates in the person's date format, as everywhere in the app.
      dateLocale={DATE_LOCALE[me.preferences.dateFormat]}
      // 401, 403, 404 or a sign-in page: the app's sign-in handler, as for a 401 of any API request.
      onSignedOut={sessionEnded}
    >
      {children}
    </UpdatesProvider>
  );
}

/** The update icon in the header: admins only. */
export function AdminUpdateButton() {
  return useHasRole("admin") ? <UpdateButton /> : null;
}
