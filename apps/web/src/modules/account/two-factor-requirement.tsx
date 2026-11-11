import { LogOut, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { authClient } from "@/lib/auth-client";
import { queryClient } from "@/lib/query";
import { useMe } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { useRefreshMe } from "./api";
import { securityMessages } from "./messages";
import { TwoFactorSetup } from "./components/two-factor-setup";

/**
 * A blocking prompt while the organization requires two-factor
 * authentication and the signed-in person has not set it up. Render it once
 * inside the signed-in layout; it shows nothing otherwise. API calls keep
 * working meanwhile (the server does not block them).
 */
export function TwoFactorRequirement() {
  const t = useT(securityMessages);
  const me = useMe();
  const refreshMe = useRefreshMe();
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
        <TwoFactorSetup hasPassword={me.security.hasPassword} onDone={() => void refreshMe()} />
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
