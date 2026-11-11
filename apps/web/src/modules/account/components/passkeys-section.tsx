import { useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { KeyRound, Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { ErrorState, LoadingState } from "@/components/states";
import { ConfirmDialog } from "@/components/records/confirm-dialog";
import { authClient } from "@/lib/auth-client";
import { useFormatter } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { accountKeys, unwrap, usePasskeys, type Passkey } from "../api";
import { securityMessages } from "../messages";

/** Asks for a name, then adds a passkey (add) or renames one (rename). */
function NameDialog(props: {
  mode: { kind: "add" } | { kind: "rename"; passkey: Passkey } | null;
  onClose: () => void;
}) {
  const t = useT(securityMessages);
  const client = useQueryClient();
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const mode = props.mode;
  const close = () => {
    setName("");
    setError(null);
    props.onClose();
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!mode) return;
    setPending(true);
    setError(null);
    try {
      if (mode.kind === "add") {
        await unwrap(authClient.passkey.addPasskey({ name: name.trim() || undefined }));
        toast.success(t("passkeyAdded"));
      } else {
        await unwrap(authClient.passkey.updatePasskey({ id: mode.passkey.id, name: name.trim() }));
        toast.success(t("renamed"));
      }
      await client.invalidateQueries({ queryKey: accountKeys.passkeys });
      close();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPending(false);
    }
  };
  return (
    <Dialog
      open={mode !== null}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent
        onOpenAutoFocus={() => setName(mode?.kind === "rename" ? (mode.passkey.name ?? "") : "")}
      >
        <DialogHeader>
          <DialogTitle>{mode?.kind === "rename" ? t("renameTitle") : t("addPasskey")}</DialogTitle>
        </DialogHeader>
        <form onSubmit={submit} noValidate>
          <FieldGroup>
            <Field data-invalid={Boolean(error)}>
              <FieldLabel htmlFor="passkey-name">{t("passkeyName")}</FieldLabel>
              <Input
                id="passkey-name"
                value={name}
                maxLength={100}
                placeholder={t("passkeyNamePlaceholder")}
                onChange={(event) => setName(event.target.value)}
              />
              {error ? <FieldError>{error}</FieldError> : null}
            </Field>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={close}>
                {t("cancel")}
              </Button>
              <Button type="submit" disabled={pending || (mode?.kind === "rename" && !name.trim())}>
                {pending ? <Spinner /> : null}
                {mode?.kind === "rename" ? t("rename") : t("addPasskey")}
              </Button>
            </DialogFooter>
          </FieldGroup>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Lists, adds, renames and removes the person's passkeys. */
export function PasskeysSection() {
  const t = useT(securityMessages);
  const format = useFormatter();
  const client = useQueryClient();
  const passkeys = usePasskeys();
  const [mode, setMode] = useState<{ kind: "add" } | { kind: "rename"; passkey: Passkey } | null>(null);
  const [removing, setRemoving] = useState<Passkey | null>(null);
  const supported = typeof window !== "undefined" && "PublicKeyCredential" in window;

  return (
    <div className="grid gap-3">
      {passkeys.isPending ? (
        <LoadingState />
      ) : passkeys.isError ? (
        <ErrorState error={passkeys.error} onRetry={() => void passkeys.refetch()} />
      ) : passkeys.data.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t("noPasskeys")}</p>
      ) : (
        <ul className="divide-y rounded-md border">
          {passkeys.data.map((passkey) => (
            <li key={passkey.id} className="flex flex-wrap items-center gap-3 px-3 py-2">
              <KeyRound className="text-muted-foreground size-4" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">{passkey.name || t("unnamed")}</div>
                <div className="text-muted-foreground text-xs">
                  {t("added", { date: format.date(new Date(passkey.createdAt)) })}
                </div>
              </div>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={`${t("rename")}: ${passkey.name || t("unnamed")}`}
                title={t("rename")}
                onClick={() => setMode({ kind: "rename", passkey })}
              >
                <Pencil />
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={`${t("remove")}: ${passkey.name || t("unnamed")}`}
                title={t("remove")}
                onClick={() => setRemoving(passkey)}
              >
                <Trash2 />
              </Button>
            </li>
          ))}
        </ul>
      )}
      <div>
        <Button
          type="button"
          variant="outline"
          disabled={!supported}
          onClick={() => setMode({ kind: "add" })}
        >
          <Plus />
          {t("addPasskey")}
        </Button>
        {!supported ? <p className="text-muted-foreground mt-1 text-xs">{t("passkeyUnsupported")}</p> : null}
      </div>
      <NameDialog mode={mode} onClose={() => setMode(null)} />
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        title={t("removeTitle", { name: removing?.name || t("unnamed") })}
        description={t("removeText")}
        confirmLabel={t("remove")}
        destructive
        onConfirm={async () => {
          if (!removing) return;
          try {
            await unwrap(authClient.passkey.deletePasskey({ id: removing.id }));
            toast.success(t("removed"));
            await client.invalidateQueries({ queryKey: accountKeys.passkeys });
          } catch (cause) {
            toast.error(cause instanceof Error ? cause.message : String(cause));
            throw cause;
          }
        }}
      />
    </div>
  );
}
