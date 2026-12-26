import { useState } from "react";
import { LogOut, Monitor, Smartphone } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@meldgrove/ui/badge";
import { Button } from "@meldgrove/ui/button";
import { ErrorState, LoadingState } from "@meldgrove/ui/states";
import { ConfirmDialog } from "@meldgrove/ui/confirm-dialog";
import { errorMessage } from "@/lib/api";
import { finishSignOut } from "@/lib/iam";
import { useFormatter, useMe } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { useRevokeSession, useSessions, useSignOutEverywhere } from "../api";
import { securityMessages } from "../messages";

const BROWSERS: [RegExp, string][] = [
  [/Edg\//, "Edge"],
  [/OPR\/|Opera/, "Opera"],
  [/Firefox\//, "Firefox"],
  [/Chrome\//, "Chrome"],
  [/Safari\//, "Safari"],
];
const SYSTEMS: [RegExp, string][] = [
  [/iPhone|iPad|iPod/, "iOS"],
  [/Android/, "Android"],
  [/Windows/, "Windows"],
  [/Mac OS X|Macintosh/, "macOS"],
  [/CrOS/, "ChromeOS"],
  [/Linux/, "Linux"],
];

/** "Firefox on Linux" from a user agent string, or null. */
export function describeUserAgent(userAgent: string | null): { label: string | null; mobile: boolean } {
  if (!userAgent) return { label: null, mobile: false };
  const browser = BROWSERS.find(([pattern]) => pattern.test(userAgent))?.[1];
  const system = SYSTEMS.find(([pattern]) => pattern.test(userAgent))?.[1];
  const mobile = /Mobile|iPhone|Android/.test(userAgent);
  if (!browser && !system) return { label: userAgent.slice(0, 60), mobile };
  return { label: [browser, system].filter(Boolean).join(" · "), mobile };
}

/** The person's sessions with "sign out" per session and "sign out everywhere". */
export function SessionsSection() {
  const t = useT(securityMessages);
  const me = useMe();
  const format = useFormatter();
  const sessions = useSessions();
  const revoke = useRevokeSession();
  const everywhere = useSignOutEverywhere();
  const [confirming, setConfirming] = useState(false);

  const end = async (id: string) => {
    try {
      await revoke.mutateAsync(id);
      toast.success(t("sessionEnded"));
    } catch (cause) {
      toast.error(errorMessage(cause));
    }
  };

  return (
    <div className="grid gap-3">
      {sessions.isPending ? (
        <LoadingState />
      ) : sessions.isError ? (
        <ErrorState error={sessions.error} onRetry={() => void sessions.refetch()} />
      ) : (
        <ul className="divide-y rounded-md border">
          {sessions.data.map((session) => {
            const device = describeUserAgent(session.userAgent);
            const Icon = device.mobile ? Smartphone : Monitor;
            return (
              <li key={session.id} className="flex flex-wrap items-center gap-3 px-3 py-2">
                <Icon className="text-muted-foreground size-4" aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{device.label ?? t("unknownDevice")}</span>
                    {session.current ? <Badge variant="secondary">{t("thisDevice")}</Badge> : null}
                  </div>
                  <div className="text-muted-foreground text-xs">
                    {[
                      session.ipAddress,
                      t("lastActive", { date: format.dateTime(session.updatedAt) }),
                      t("signedIn", { date: format.dateTime(session.createdAt) }),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </div>
                </div>
                {session.current ? null : (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={revoke.isPending}
                    aria-label={`${t("signOut")}: ${device.label ?? t("unknownDevice")}`}
                    onClick={() => void end(session.id)}
                  >
                    {t("signOut")}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <div>
        <Button type="button" variant="outline" onClick={() => setConfirming(true)}>
          <LogOut />
          {t("signOutEverywhere")}
        </Button>
      </div>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t("signOutEverywhereTitle")}
        description={t("signOutEverywhereText")}
        confirmLabel={t("signOutEverywhere")}
        destructive
        onConfirm={async () => {
          let result;
          try {
            result = await everywhere.mutateAsync();
          } catch (cause) {
            toast.error(errorMessage(cause));
            throw cause;
          }
          finishSignOut(result.url, !!me.security.oidc);
        }}
      />
    </div>
  );
}
