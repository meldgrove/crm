import { useId, useState, type FormEvent } from "react";
import type { AttendanceProvider, AttendanceSettings, AttendanceSetting } from "@crm/shared/api/attendance";
import { Button } from "@meldgrove/ui/button";
import { ConfirmDialog } from "@meldgrove/ui/confirm-dialog";
import { Input } from "@meldgrove/ui/input";
import { Card, CardHeader, CardTitle, CardContent, CardDescription } from "@meldgrove/ui/card";
import { Field, FieldLabel, FieldError } from "@meldgrove/ui/field";
import { SecretField, initialSecret, secretPayload } from "@meldgrove/ui/secret-field";
import { useFormatter } from "@/hooks/use-me";
import { ApiError } from "@/lib/api";
import { useT } from "@/i18n";
import { messages } from "./messages";
import { useSave } from "./api";

type Source = AttendanceSettings["sources"][number];
export function SourceCard({ provider, source }: { provider: AttendanceProvider; source?: Source }) {
  const t = useT(messages);
  const formatter = useFormatter();
  const id = useId();
  const zoom = provider === "zoom";
  const stored = !!source;
  const [credential, setCredential] = useState(initialSecret(stored));
  const [webhook, setWebhook] = useState(initialSecret(stored));
  const [confirm, setConfirm] = useState<AttendanceSetting>();
  const [meetingIds, setMeetingIds] = useState(source?.meetingIds.join(", ") ?? "");
  const save = useSave();
  const fields = save.error instanceof ApiError ? save.error.fields : undefined;
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const account = String(data.get("account")).trim();
    const secret = secretPayload(credential) ?? undefined;
    const input: AttendanceSetting = zoom
      ? {
          action: "zoom",
          accountId: account,
          clientId: String(data.get("client")),
          clientSecret: secret,
          webhookSecret: secretPayload(webhook) ?? undefined,
          meetingIds: meetingIds.split(/[,\s]+/).filter(Boolean),
        }
      : { action: "event", origin: account, token: secret };
    if (input.action === "zoom" && source?.meetingIds.some((meeting) => !input.meetingIds.includes(meeting)))
      setConfirm(input);
    else save.mutate(input, { onSuccess: clearSecrets });
  }
  function clearSecrets() {
    setCredential(initialSecret(true));
    setWebhook(initialSecret(true));
    save.reset();
  }
  const accountKey = zoom ? "accountId" : "origin";
  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle>{t(provider)}</CardTitle>
        <CardDescription>{t(zoom ? "zoomHelp" : "eventHelp")}</CardDescription>
        {source ? (
          <p className={source.issue ? "text-destructive text-sm" : "text-muted-foreground text-sm"}>
            {source.issue
              ? t(source.issue)
              : source.checkedAt
                ? t("checked", { date: formatter.dateTime(source.checkedAt) })
                : t("processing")}
          </p>
        ) : null}
      </CardHeader>
      <CardContent className="grid gap-3">
        <form onSubmit={submit} className="grid min-w-0 gap-4">
          {zoom ? (
            <Field>
              <FieldLabel htmlFor={id + "url"}>{t("webhook")}</FieldLabel>
              <Input
                id={id + "url"}
                readOnly
                value={window.location.origin + "/api/v1/attendance/zoom"}
                onFocus={(e) => e.target.select()}
              />
            </Field>
          ) : null}
          <Field>
            <FieldLabel htmlFor={id}>{t(zoom ? "account" : "origin")}</FieldLabel>
            <Input
              id={id}
              type={zoom ? "text" : "url"}
              name="account"
              required
              defaultValue={source?.account}
              readOnly={stored}
            />
            <FieldError>{fields?.[accountKey]?.join(" ")}</FieldError>
          </Field>
          {zoom ? (
            <Field>
              <FieldLabel htmlFor={id + "client"}>{t("client")}</FieldLabel>
              <Input id={id + "client"} name="client" required defaultValue={source?.clientId ?? ""} />
              <FieldError>{fields?.clientId?.join(" ")}</FieldError>
            </Field>
          ) : null}
          <SecretField
            id={id + "secret"}
            label={t(zoom ? "secret" : "token")}
            value={credential}
            onChange={setCredential}
            stored={stored}
            error={fields?.[zoom ? "clientSecret" : "token"]?.join(" ")}
          />
          {zoom ? (
            <>
              <SecretField
                id={id + "hook"}
                label={t("webhookSecret")}
                value={webhook}
                onChange={setWebhook}
                stored={stored}
                error={fields?.webhookSecret?.join(" ")}
              />
              <Field>
                <FieldLabel htmlFor={id + "meetings"}>{t("meetingIds")}</FieldLabel>
                <Input
                  id={id + "meetings"}
                  value={meetingIds}
                  onChange={(e) => setMeetingIds(e.target.value)}
                />
                <FieldError>
                  {Object.entries(fields ?? {})
                    .filter(([key]) => key.startsWith("meetingIds"))
                    .flatMap(([, value]) => value)
                    .join(" ")}
                </FieldError>
              </Field>
            </>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={save.isPending}>
              {t("save")}
            </Button>
            {stored ? (
              <Button
                type="button"
                variant="outline"
                disabled={save.isPending}
                onClick={() => setConfirm({ action: "disconnect", provider })}
              >
                {t("disconnect")}
              </Button>
            ) : null}
          </div>
        </form>
        {source?.meetingIds.map((meetingId) => (
          <div key={meetingId} className="flex flex-wrap items-center gap-2 text-sm">
            <span>{meetingId}</span>
            <Button
              variant="link"
              size="sm"
              disabled={save.isPending}
              onClick={() => save.mutate({ action: "discover", meetingId })}
            >
              {t("discover")}
            </Button>
          </div>
        ))}
        <ConfirmDialog
          open={!!confirm}
          onOpenChange={(open) => !open && setConfirm(undefined)}
          title={t("removeTitle")}
          description={t(confirm?.action === "disconnect" ? "disconnectText" : "removeText")}
          confirmLabel={t(confirm?.action === "disconnect" ? "disconnect" : "save")}
          destructive
          onConfirm={async () => {
            if (confirm) {
              await save.mutateAsync(confirm);
              clearSecrets();
              setConfirm(undefined);
            }
          }}
        />
      </CardContent>
    </Card>
  );
}
