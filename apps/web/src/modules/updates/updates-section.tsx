import { useId, useState } from "react";
import { toast } from "sonner";
import type { UpdateChannel, UpdaterStatus } from "@crm/shared/api/updates";
import { ErrorState, LoadingState } from "@/components/states";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Spinner } from "@/components/ui/spinner";
import { errorMessage } from "@/lib/api";
import { useT } from "@/i18n";
import { useSetUpdateChannel, useUpdates } from "./api";
import { messages } from "./messages";
import { cooldownParts, windowParts } from "./state";

type T = ReturnType<typeof useT<(typeof messages)["en"]>>;

function cooldownText(t: T, cooldown: string | null) {
  const parts = cooldownParts(cooldown);
  return parts ? t(parts.unit, { count: parts.count }) : null;
}

/** When updates install by themselves on this server. */
function automaticText(t: T, status: UpdaterStatus) {
  if (status.mode === "off" || !status.automatic) return t("autoOff");
  if (status.mode === "platform") return t("autoPlatform");
  const window = windowParts(status.window);
  const range = window ? { ...window, timezone: status.timezone } : null;
  const cooldown = status.channel === "stable" ? cooldownText(t, status.cooldown) : null;
  if (cooldown) {
    return range ? t("autoReleasesWindow", { cooldown, ...range }) : t("autoReleases", { cooldown });
  }
  return range ? t("autoNextCheckWindow", range) : t("autoNextCheck");
}

/**
 * Admin → Settings, "Updates": the installed version, the update channel and
 * when updates install automatically.
 */
export function UpdatesSection() {
  const t = useT(messages);
  const id = useId();
  const query = useUpdates();
  const save = useSetUpdateChannel();
  const [choice, setChoice] = useState<UpdateChannel | null>(null);
  const [error, setError] = useState<string | null>(null);
  const response = query.data;
  const status = response?.updater ?? null;
  const current = status?.channel ?? "stable";
  const selected = choice ?? current;
  const locked = status?.channelLocked ?? null;
  const disabled = !status || locked !== null || save.isPending;
  const cooldown = cooldownText(t, status?.cooldown ?? null);

  const submit = async () => {
    if (!choice || choice === current) return;
    setError(null);
    try {
      const result = await save.mutateAsync(choice);
      // Saved only when the update service answered with the chosen channel; else keep the choice.
      if (!result.reachable || !result.updater) return setError(result.error ?? t("unreachable"));
      if (result.updater.channel !== choice) return setError(t("channelNotSaved"));
      setChoice(null);
      toast.success(t("channelSaved"));
    } catch (cause) {
      setError(errorMessage(cause));
    }
  };

  const option = (value: UpdateChannel, label: string, description: string) => (
    <Field orientation="horizontal" className="items-start" data-disabled={disabled || undefined}>
      <RadioGroupItem value={value} id={`${id}-${value}`} className="mt-0.5" />
      <FieldContent>
        <FieldLabel htmlFor={`${id}-${value}`}>{label}</FieldLabel>
        <FieldDescription>{description}</FieldDescription>
      </FieldContent>
    </Field>
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("updates")}</CardTitle>
        <CardDescription>{t("sectionText", { app: t("app") })}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        {query.isPending ? (
          <LoadingState />
        ) : query.isError ? (
          <ErrorState error={query.error} onRetry={() => void query.refetch()} />
        ) : (
          <>
            <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[max-content_1fr]">
              <dt className="text-muted-foreground">{t("installedVersion")}</dt>
              <dd className="flex flex-wrap items-center gap-2 font-medium">
                {response?.app.version ?? t("development")}
                {status?.available ? (
                  <Badge variant="secondary">
                    {t("available")} · {status.available.version}
                  </Badge>
                ) : status?.attention ? (
                  <Badge variant="outline">{t("attention", { version: status.attention.version })}</Badge>
                ) : null}
              </dd>
              {status ? (
                <>
                  <dt className="text-muted-foreground">{t("channel")}</dt>
                  <dd className="font-medium">{t(status.channel)}</dd>
                  <dt className="text-muted-foreground">{t("automatic")}</dt>
                  <dd>{automaticText(t, status)}</dd>
                </>
              ) : null}
            </dl>

            {!response?.reachable || !status ? (
              <Alert>
                <AlertDescription>
                  <p>{t("sectionUnreachable")}</p>
                  {response?.error ? (
                    <p className="text-muted-foreground break-words">{response.error}</p>
                  ) : null}
                </AlertDescription>
              </Alert>
            ) : null}

            <FieldSet disabled={disabled}>
              <FieldLegend variant="label">{t("channel")}</FieldLegend>
              <RadioGroup
                value={selected}
                disabled={disabled}
                onValueChange={(value) => {
                  setError(null);
                  setChoice(value as UpdateChannel);
                }}
              >
                {option(
                  "stable",
                  `${t("stable")} (${t("recommended")})`,
                  cooldown ? t("stableText", { cooldown }) : t("stableTextNoCooldown"),
                )}
                {option("preview", t("preview"), t("previewText"))}
              </RadioGroup>
              {locked ? <FieldDescription className="text-foreground">{locked}</FieldDescription> : null}
              <FieldDescription>{t("switchBack")}</FieldDescription>
            </FieldSet>

            <div className="flex flex-wrap items-center justify-end gap-3">
              {error ? (
                <span role="alert" className="text-destructive mr-auto text-sm break-words">
                  {error}
                </span>
              ) : null}
              <Button
                type="button"
                disabled={disabled || choice === null || choice === current}
                onClick={() => void submit()}
              >
                {save.isPending ? <Spinner /> : null}
                {t("saveChannel")}
              </Button>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
