import { useState, type FormEvent } from "react";
import QRCode from "react-qr-code";
import { Copy, Download } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@meldgrove/ui/button";
import { Input } from "@meldgrove/ui/input";
import { SecretInput } from "@meldgrove/ui/secret-input";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@meldgrove/ui/field";
import { Spinner } from "@meldgrove/ui/spinner";
import { authClient } from "@/lib/auth-client";
import { useT } from "@/i18n";
import { unwrap } from "../api";
import { securityMessages } from "../messages";

/** The setup key of an `otpauth://` URI, grouped for typing by hand. */
export function secretOf(uri: string): string {
  try {
    const secret = new URL(uri).searchParams.get("secret") ?? "";
    return secret.replace(/(.{4})/g, "$1 ").trim();
  } catch {
    return "";
  }
}

/** Backup codes with copy and download. */
export function BackupCodes(props: { codes: string[] }) {
  const t = useT(securityMessages);
  const text = props.codes.join("\n");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(t("codesCopied"));
    } catch {
      // Clipboard blocked: the codes stay selectable.
    }
  };
  const download = () => {
    const url = URL.createObjectURL(new Blob([`${text}\n`], { type: "text/plain" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "backup-codes.txt";
    link.click();
    URL.revokeObjectURL(url);
  };
  return (
    <div className="grid gap-2">
      <ul
        className="bg-muted grid grid-cols-2 gap-x-6 gap-y-1 rounded-md p-3 font-mono text-sm"
        aria-label={t("backupTitle")}
      >
        {props.codes.map((code) => (
          <li key={code}>{code}</li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="sm" onClick={() => void copy()}>
          <Copy />
          {t("copyCodes")}
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={download}>
          <Download />
          {t("downloadCodes")}
        </Button>
      </div>
    </div>
  );
}

type Started = { totpURI: string; backupCodes: string[] };

/**
 * Turns on two-factor authentication: confirm with the password (if the
 * person has one), scan the QR code, keep the backup codes, enter a code.
 */
export function TwoFactorSetup(props: { hasPassword: boolean; onDone: () => void; onCancel?: () => void }) {
  const t = useT(securityMessages);
  const [password, setPassword] = useState("");
  const [started, setStarted] = useState<Started | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const start = async (event?: FormEvent) => {
    event?.preventDefault();
    setPending(true);
    setError(null);
    try {
      const result = await unwrap(
        authClient.twoFactor.enable(props.hasPassword ? { password } : ({} as { password: string })),
      );
      if (!("totpURI" in result) || !result.totpURI) throw new Error(t("invalidCode"));
      setStarted({ totpURI: result.totpURI, backupCodes: result.backupCodes });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPending(false);
    }
  };

  const verify = async (event: FormEvent) => {
    event.preventDefault();
    setPending(true);
    setError(null);
    try {
      await unwrap(authClient.twoFactor.verifyTotp({ code: code.replace(/\s/g, "") }));
      toast.success(t("enabled"));
      props.onDone();
    } catch {
      setError(t("invalidCode"));
    } finally {
      setPending(false);
    }
  };

  if (!started) {
    return props.hasPassword ? (
      <form onSubmit={start} noValidate className="max-w-md">
        <FieldGroup>
          <Field data-invalid={Boolean(error)}>
            <FieldLabel htmlFor="two-factor-password">{t("confirmWithPassword")}</FieldLabel>
            <SecretInput
              id="two-factor-password"
              autoComplete="current-password"
              value={password}
              aria-invalid={Boolean(error)}
              onChange={(event) => setPassword(event.target.value)}
            />
            {error ? <FieldError>{error}</FieldError> : null}
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={pending || !password}>
              {pending ? <Spinner /> : null}
              {t("continue")}
            </Button>
            {props.onCancel ? (
              <Button type="button" variant="outline" onClick={props.onCancel}>
                {t("cancel")}
              </Button>
            ) : null}
          </div>
        </FieldGroup>
      </form>
    ) : (
      <div className="grid gap-2">
        <div className="flex flex-wrap gap-2">
          <Button type="button" disabled={pending} onClick={() => void start()}>
            {pending ? <Spinner /> : null}
            {t("setUp")}
          </Button>
          {props.onCancel ? (
            <Button type="button" variant="outline" onClick={props.onCancel}>
              {t("cancel")}
            </Button>
          ) : null}
        </div>
        {error ? <FieldError>{error}</FieldError> : null}
      </div>
    );
  }

  return (
    <form onSubmit={verify} noValidate>
      <FieldGroup>
        <section className="grid gap-2" aria-labelledby="two-factor-scan">
          <h3 id="two-factor-scan" className="font-medium">
            {t("scanTitle")}
          </h3>
          <p className="text-muted-foreground text-sm">{t("scanText")}</p>
          <div className="w-fit rounded-md border bg-white p-3">
            <QRCode value={started.totpURI} size={176} title={t("scanTitle")} />
          </div>
          <Field className="max-w-sm">
            <FieldLabel htmlFor="two-factor-key">{t("secretKey")}</FieldLabel>
            <SecretInput
              id="two-factor-key"
              readOnly
              copyable
              value={secretOf(started.totpURI)}
              inputClassName="font-mono text-xs"
              autoComplete="off"
            />
          </Field>
        </section>
        <section className="grid gap-2" aria-labelledby="two-factor-backup">
          <h3 id="two-factor-backup" className="font-medium">
            {t("backupTitle")}
          </h3>
          <p className="text-muted-foreground text-sm">{t("backupText")}</p>
          <BackupCodes codes={started.backupCodes} />
        </section>
        <Field data-invalid={Boolean(error)} className="max-w-xs">
          <FieldLabel htmlFor="two-factor-code" className="text-base">
            {t("verifyTitle")}
          </FieldLabel>
          <Input
            id="two-factor-code"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={8}
            value={code}
            aria-invalid={Boolean(error)}
            aria-describedby="two-factor-code-hint"
            onChange={(event) => setCode(event.target.value)}
          />
          <FieldDescription id="two-factor-code-hint">{t("code")}</FieldDescription>
          {error ? <FieldError>{error}</FieldError> : null}
        </Field>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={pending || code.replace(/\s/g, "").length < 6}>
            {pending ? <Spinner /> : null}
            {t("verify")}
          </Button>
          {props.onCancel ? (
            <Button type="button" variant="outline" onClick={props.onCancel}>
              {t("cancel")}
            </Button>
          ) : null}
        </div>
      </FieldGroup>
    </form>
  );
}
