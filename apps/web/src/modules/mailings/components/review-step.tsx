import { useEffect, useId, useState, type ReactNode } from "react";
import { CalendarClock, Send, Share2, TestTube2, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import type { UseQueryResult } from "@tanstack/react-query";
import type { Mailing, MailingAudiencePreview, MailingPreview } from "@crm/shared/api/mailings";
import { Alert, AlertDescription } from "@meldgrove/ui/alert";
import { Button } from "@meldgrove/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@meldgrove/ui/card";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@meldgrove/ui/field";
import { Input } from "@meldgrove/ui/input";
import { RadioGroup, RadioGroupItem } from "@meldgrove/ui/radio-group";
import { Spinner } from "@meldgrove/ui/spinner";
import { LoadingState } from "@meldgrove/ui/states";
import { ConfirmDialog } from "@meldgrove/ui/confirm-dialog";
import { RecordPicker } from "@/components/records/pickers";
import { isVersionConflict } from "@/components/records/record-draft";
import { ShareDialog } from "@/components/records/share-dialog";
import { EmailFrame } from "@/modules/emails/components/email-frame";
import { useFormatter, useHasRole, useMe } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { errorMessage } from "@/lib/api";
import { isoToZonedInput, zonedInputToIso, type Ref } from "@/lib/records";
import { useMailingPreview, useSendMailing, useTestMailing } from "../api";
import { mailingMessages } from "../messages";

function SummaryRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-0.5 sm:grid-cols-[10rem_minmax(0,1fr)] sm:gap-3">
      <dt className="text-muted-foreground text-sm">{label}</dt>
      <dd className="min-w-0 text-sm break-words">{children}</dd>
    </div>
  );
}

/** Step 3: summary, preview as a contact, test copy, and sending now or later (managers). */
export function ReviewStep(props: {
  /** The saved mailing: what is shown, counted and sent. */
  mailing: Mailing;
  audience: UseQueryResult<MailingAudiencePreview>;
  onSent: () => void;
  /** The mailing changed on the server; read it again. */
  onStale: () => Promise<unknown>;
}) {
  const { mailing } = props;
  const t = useT(mailingMessages);
  const tc = useT(common);
  const format = useFormatter();
  const me = useMe();
  const ids = useId();
  const canSend = useHasRole("manager");
  const [contact, setContact] = useState<Ref | null>(null);
  const [preview, setPreview] = useState<MailingPreview | null>(null);
  const [when, setWhen] = useState<"now" | "later">("now");
  const [at, setAt] = useState(() =>
    isoToZonedInput(new Date(Date.now() + 3_600_000).toISOString(), me.preferences.timeZone),
  );
  const [atError, setAtError] = useState<string | null>(null);
  // The version the question is about. When another one arrives, the question is void.
  const [confirming, setConfirming] = useState<string | null>(null);
  const [sharing, setSharing] = useState(false);
  const render = useMailingPreview();
  const test = useTestMailing(mailing.id);
  const send = useSendMailing(mailing.id);
  // Never the number of another audience while the saved one is being counted.
  const recipients = !mailing.audience
    ? 0
    : props.audience.isPlaceholderData
      ? undefined
      : props.audience.data?.recipients;

  const { mutateAsync } = render;
  useEffect(() => {
    let current = true;
    mutateAsync({ subject: mailing.subject, bodyHtml: mailing.bodyHtml, contactId: contact?.id ?? null })
      .then((result) => current && setPreview(result))
      .catch((error: unknown) => current && toast.error(errorMessage(error)));
    return () => {
      current = false;
    };
  }, [mailing.subject, mailing.bodyHtml, contact, mutateAsync]);

  const scheduledIso = when === "later" ? zonedInputToIso(at, me.preferences.timeZone) : null;
  const requestSend = () => {
    if (when === "later" && (!scheduledIso || new Date(scheduledIso).getTime() <= Date.now())) {
      setAtError(t("scheduleInvalid"));
      return;
    }
    setAtError(null);
    setConfirming(mailing.updatedAt);
  };
  const confirmSend = async () => {
    try {
      await send.mutateAsync({
        scheduledAt: when === "later" ? scheduledIso : null,
        expectedUpdatedAt: confirming ?? mailing.updatedAt,
      });
      toast.success(when === "later" ? t("scheduled") : t("sendStarted"));
      props.onSent();
    } catch (error) {
      toast.error(errorMessage(error));
      if (isVersionConflict(error)) await props.onStale();
      throw error;
    }
  };
  const sendTest = async () => {
    try {
      const result = await test.mutateAsync({ contactId: contact?.id ?? null });
      toast.success(t("testSent", { email: result.to }));
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };
  const tracking =
    mailing.trackOpens && mailing.trackClicks
      ? t("trackingOn")
      : mailing.trackOpens
        ? t("trackingOpensOnly")
        : mailing.trackClicks
          ? t("trackingClicksOnly")
          : t("trackingOff");

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>{t("summary")}</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="flex flex-col gap-2">
            <SummaryRow label={t("name")}>{mailing.name}</SummaryRow>
            <SummaryRow label={t("subject")}>{mailing.subject || t("noSubject")}</SummaryRow>
            <SummaryRow label={t("sender")}>{mailing.account?.label ?? t("defaultAccount")}</SummaryRow>
            <SummaryRow label={t("audience")}>
              {mailing.audience ? t(`kind_${mailing.audience.kind}`) : "—"}
              {mailing.audienceLabel ? `: ${mailing.audienceLabel}` : ""}
              {" · "}
              {recipients === undefined
                ? props.audience.isError
                  ? errorMessage(props.audience.error)
                  : t("counting")
                : recipients === 1
                  ? t("recipientsLiveOne")
                  : t("recipientsLive", { count: format.number(recipients) })}
            </SummaryRow>
            <SummaryRow label={t("tracking")}>{tracking}</SummaryRow>
          </dl>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t("previewTitle")}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <Field className="sm:max-w-sm">
              <FieldLabel htmlFor={`${ids}-contact`}>{t("previewAs")}</FieldLabel>
              <RecordPicker
                id={`${ids}-contact`}
                entityType="contact"
                value={contact}
                onChange={setContact}
                placeholder={t("previewSample")}
                noneLabel={t("previewSample")}
              />
            </Field>
            <Button type="button" variant="outline" disabled={test.isPending} onClick={() => void sendTest()}>
              {test.isPending ? <Spinner /> : <TestTube2 />}
              {t("sendTest")}
            </Button>
          </div>
          <p className="text-muted-foreground text-sm">{t("testHint")}</p>
          {!preview ? (
            <LoadingState />
          ) : (
            <>
              {preview.unknownFields.length > 0 ? (
                <Alert variant="destructive">
                  <TriangleAlert />
                  <AlertDescription>
                    {t("unknownFields", {
                      fields: preview.unknownFields.map((key) => `{{${key}}}`).join(", "),
                    })}
                  </AlertDescription>
                </Alert>
              ) : null}
              <p className="font-medium break-words">{preview.subject || t("noSubject")}</p>
              <EmailFrame html={preview.html} title={t("emailFrame")} className="rounded-md border" />
            </>
          )}
        </CardContent>
      </Card>

      {canSend ? (
        <Card>
          <CardHeader>
            <CardTitle>{t("whenToSend")}</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <FieldSet>
              <FieldLegend variant="label" className="sr-only">
                {t("whenToSend")}
              </FieldLegend>
              <RadioGroup value={when} onValueChange={(value) => setWhen(value as "now" | "later")}>
                <Field orientation="horizontal">
                  <RadioGroupItem value="now" id={`${ids}-now`} />
                  <FieldLabel htmlFor={`${ids}-now`}>{t("sendNow")}</FieldLabel>
                </Field>
                <Field orientation="horizontal">
                  <RadioGroupItem value="later" id={`${ids}-later`} />
                  <FieldLabel htmlFor={`${ids}-later`}>{t("sendLater")}</FieldLabel>
                </Field>
              </RadioGroup>
            </FieldSet>
            {when === "later" ? (
              <Field data-invalid={atError ? true : undefined} className="sm:max-w-xs">
                <FieldLabel htmlFor={`${ids}-at`}>{t("scheduleAt")}</FieldLabel>
                <FieldContent>
                  <Input
                    id={`${ids}-at`}
                    type="datetime-local"
                    value={at}
                    onChange={(event) => setAt(event.target.value)}
                    aria-invalid={atError ? true : undefined}
                  />
                  <FieldDescription>{t("scheduleHint", { zone: me.preferences.timeZone })}</FieldDescription>
                  <FieldError errors={atError ? [{ message: atError }] : undefined} />
                </FieldContent>
              </Field>
            ) : null}
            {confirming !== null && confirming !== mailing.updatedAt ? (
              <Alert variant="destructive">
                <TriangleAlert />
                <AlertDescription>{t("changedBeforeSend")}</AlertDescription>
              </Alert>
            ) : null}
            <div>
              <Button type="button" disabled={send.isPending || !recipients} onClick={requestSend}>
                {when === "later" ? <CalendarClock /> : <Send />}
                {when === "later" ? t("scheduleButton") : t("sendButton")}
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : (
        <Alert>
          <AlertDescription className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <span>{t("managerOnly")}</span>
            <Button type="button" variant="outline" size="sm" onClick={() => setSharing(true)}>
              <Share2 />
              {tc("share")}
            </Button>
          </AlertDescription>
        </Alert>
      )}

      <ConfirmDialog
        open={confirming === mailing.updatedAt}
        onOpenChange={(open) => !open && setConfirming(null)}
        title={
          when === "later"
            ? t("confirmScheduleTitle", { name: mailing.name })
            : t("confirmSendTitle", { name: mailing.name })
        }
        description={
          when === "later"
            ? t("confirmScheduleText", { time: scheduledIso ? format.dateTime(scheduledIso) : "" })
            : t("confirmSendText", { count: format.number(recipients ?? 0) })
        }
        confirmLabel={when === "later" ? t("scheduleButton") : t("sendButton")}
        onConfirm={confirmSend}
      />
      <ShareDialog
        entityType="mailing"
        ids={[mailing.id]}
        name={mailing.name}
        open={sharing}
        onOpenChange={setSharing}
      />
    </div>
  );
}
