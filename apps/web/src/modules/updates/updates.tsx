import { updateTransport } from "@/lib/update-transport";
import type { ReactNode } from "react";
import { UpdateButton, UpdatesProvider } from "@meldgrove/ui/updates";
import { DATE_LOCALE } from "@crm/shared/format";
import { useHasRole, useMe } from "@/hooks/use-me";
import { sessionEnded } from "@/lib/api";

/** The deployment guide's section for admins without an update service. */
const DEPLOYMENT_GUIDE = "https://github.com/meldgrove/crm/blob/main/docs/deployment.md#automatic-updates";

/**
 * Superadmins: the update status that the header button and Admin → Settings
 * share (polling, installing, following the restart). Everyone else gets 404
 * from the routes, so nothing asks for them.
 */
export function AdminUpdates({ children }: { children: ReactNode }) {
  const me = useMe();
  if (!useHasRole("superadmin")) return children;
  return (
    <UpdatesProvider
      appName="Meldgrove CRM"
      // The Compose project of a server set up as in docs/deployment.md (/srv/crm).
      project="crm"
      transport={updateTransport}
      guideUrl={DEPLOYMENT_GUIDE}
      // Dates in the person's date format and time zone, as everywhere in the app.
      dateLocale={DATE_LOCALE[me.preferences.dateFormat]}
      timeZone={me.preferences.timeZone}
      // An ended session (401, sign-in page): the app's sign-in handler, as for a 401 of any
      // API request. A lost admin role (403, 404) only stops the requests.
      onSignedOut={(reason) => {
        if (reason === "signed-out") sessionEnded();
      }}
    >
      {children}
    </UpdatesProvider>
  );
}

/** The update icon in the header: superadmins only. */
export function AdminUpdateButton() {
  return useHasRole("superadmin") ? <UpdateButton /> : null;
}
