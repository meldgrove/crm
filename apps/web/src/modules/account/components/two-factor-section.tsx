import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { authClient } from "@/lib/auth-client";
import { useMe } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { unwrap, useRefreshMe } from "../api";
import { securityMessages } from "../messages";
import { BackupCodes, TwoFactorSetup } from "./two-factor-setup";

type Action = "disable" | "regenerate";

/** Asks for the password (if any), then turns two-factor off or renews backup codes. */
function ConfirmAction(props: { action: Action | null; hasPassword: boolean; onClose: () => void }) {
  const t = useT(securityMessages);
  const refreshMe = useRefreshMe();
  const [password, setPassword] = useState("");
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const close = () => {
    setPassword("");
    setCodes(null);
    setError(null);
    props.onClose();
  };
  const body = (props.hasPassword ? { password } : {}) as { password: string };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setPending(true);
    setError(null);
    try {
      if (props.action === "disable") {
        await unwrap(authClient.twoFactor.disable(body));
        toast.success(t("disabled"));
        await refreshMe();
        close();
      } else {
        const result = await unwrap(authClient.twoFactor.generateBackupCodes(body));
        setCodes(result.backupCodes);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPending(false);
    }
  };
  const disable = props.action === "disable";
  return (
    <Dialog open={props.action !== null} onOpenChange={(open) => !open && close()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {codes ? t("newCodes") : disable ? t("disableTitle") : t("regenerateTitle")}
          </DialogTitle>
          <DialogDescription>
            {codes ? t("backupText") : disable ? t("disableText") : t("regenerateText")}
          </DialogDescription>
        </DialogHeader>
        {codes ? (
          <>
            <BackupCodes codes={codes} />
            <DialogFooter>
              <Button type="button" onClick={close}>
                {t("done")}
              </Button>
            </DialogFooter>
          </>
        ) : (
          <form onSubmit={submit} noValidate>
            <FieldGroup>
              {props.hasPassword ? (
                <Field data-invalid={Boolean(error)}>
                  <FieldLabel htmlFor="two-factor-confirm-password">{t("confirmWithPassword")}</FieldLabel>
                  <Input
                    id="two-factor-confirm-password"
                    type="password"
                    autoComplete="current-password"
                    value={password}
                    aria-invalid={Boolean(error)}
                    onChange={(event) => setPassword(event.target.value)}
                  />
                </Field>
              ) : null}
              {error ? <FieldError>{error}</FieldError> : null}
              <DialogFooter>
                <Button type="button" variant="outline" onClick={close}>
                  {t("cancel")}
                </Button>
                <Button
                  type="submit"
                  variant={disable ? "destructive" : "default"}
                  disabled={pending || (props.hasPassword && !password)}
                >
                  {pending ? <Spinner /> : null}
                  {disable ? t("disable") : t("regenerate")}
                </Button>
              </DialogFooter>
            </FieldGroup>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Two-factor status with setup, backup codes and turning it off. */
export function TwoFactorSection() {
  const t = useT(securityMessages);
  const me = useMe();
  const refreshMe = useRefreshMe();
  const [settingUp, setSettingUp] = useState(false);
  const [action, setAction] = useState<Action | null>(null);
  const enabled = me.user.twoFactorEnabled;
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={enabled ? "secondary" : "outline"}>
          {enabled ? t("twoFactorOn") : t("twoFactorOff")}
        </Badge>
        <span className="text-muted-foreground text-sm">{t("twoFactorText")}</span>
      </div>
      {enabled ? (
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" onClick={() => setAction("regenerate")}>
            {t("regenerate")}
          </Button>
          <Button type="button" variant="outline" onClick={() => setAction("disable")}>
            {t("disable")}
          </Button>
        </div>
      ) : settingUp ? (
        <TwoFactorSetup
          hasPassword={me.security.hasPassword}
          onDone={() => {
            setSettingUp(false);
            void refreshMe();
          }}
          onCancel={() => setSettingUp(false)}
        />
      ) : (
        <div>
          <Button type="button" onClick={() => setSettingUp(true)}>
            {t("setUp")}
          </Button>
        </div>
      )}
      <ConfirmAction action={action} hasPassword={me.security.hasPassword} onClose={() => setAction(null)} />
    </div>
  );
}
