import { LogOut, ShieldCheck } from "lucide-react";
import { Button } from "@meldgrove/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@meldgrove/ui/dialog";
import { LoadingState } from "@meldgrove/ui/states";
import { authClient } from "@/lib/auth-client";
import { queryClient } from "@/lib/query";
import { useMe } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { securityMessages } from "./messages";
import { lazyPart } from "@/components/lazy-part";

/** Few people ever see it, so it is no part of the signed-in layout's code. */
const TwoFactorSetup = lazyPart(() => import("./components/two-factor-setup"), "TwoFactorSetup", {
  loading: <LoadingState />,
});

/**
 * A blocking prompt while the organization requires two-factor
 * authentication and the signed-in person has not set it up. Render it once
 * inside the signed-in layout. The server also gates protected API calls.
 */
export function TwoFactorRequirement() {
  const t = useT(securityMessages);
  const me = useMe();
  if (!me.security.twoFactorRequired) return null;
  const signOut = async () => {
    await authClient.signOut();
    queryClient.clear();
    window.location.assign("/login");
  };
  const block = (event: Event) => event.preventDefault();
  return (
    <Dialog open onOpenChange={() => undefined}>
      <DialogContent
        showCloseButton={false}
        onEscapeKeyDown={block}
        onPointerDownOutside={block}
        onInteractOutside={block}
        className="max-h-[90svh] overflow-y-auto sm:max-w-xl"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ShieldCheck className="size-5" aria-hidden="true" />
            {t("requiredTitle")}
          </DialogTitle>
          <DialogDescription>{t("requiredText")}</DialogDescription>
        </DialogHeader>
        {/* Calls the server refused until now (pages behind the dialog) load again. */}
        <TwoFactorSetup
          hasPassword={me.security.hasPassword}
          onDone={() => void queryClient.invalidateQueries()}
        />
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => void signOut()}>
            <LogOut />
            {t("requiredSignOut")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
