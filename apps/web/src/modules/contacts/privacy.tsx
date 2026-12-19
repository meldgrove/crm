import type { EmailDirection, EmailStatus } from "@crm/shared/api/email";
import type { MailingRecipientStatus } from "@crm/shared/api/mailings";
import { messages as activityMessages } from "@/modules/activities/messages";
import { mailingMessages } from "@/modules/mailings/messages";
import { FieldValue } from "@/components/records/field-value";
import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ShieldCheck } from "lucide-react";
import type { PersonalReport, PrivacyPreview, PrivacyItem } from "@crm/shared/api/privacy";
import { Button } from "@meldgrove/ui/button";
import { Checkbox } from "@meldgrove/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@meldgrove/ui/dialog";
import { Label } from "@meldgrove/ui/label";
import { RadioGroup, RadioGroupItem } from "@meldgrove/ui/radio-group";
import { ErrorState, LoadingState } from "@meldgrove/ui/states";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@meldgrove/ui/tabs";
import { useFieldCatalog } from "@/components/records/hooks";
import { useFormatter } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { api, errorMessage } from "@/lib/api";
import { privacyMessages } from "./messages";

type Props = { id: string; name: string };

export function ContactPrivacy({ id, name }: Props) {
  const t = useT(privacyMessages);
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        <ShieldCheck />
        {t("privacy")}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle className="[overflow-wrap:anywhere]">{t("title", { name })}</DialogTitle>
            <DialogDescription>{t("hint")}</DialogDescription>
          </DialogHeader>
          {open ? <Preview id={id} close={() => setOpen(false)} /> : null}
        </DialogContent>
      </Dialog>
    </>
  );
}

function Preview({ id, close }: { id: string; close: () => void }) {
  const preview = useQuery({
    staleTime: 0,
    queryKey: ["contacts", "privacy", id],
    queryFn: () => api.post<PrivacyPreview>(`/contacts/${id}/privacy/preview`),
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  if (preview.isError) return <ErrorState error={preview.error} onRetry={() => void preview.refetch()} />;
  if (preview.isPending || preview.isFetching) return <LoadingState />;
  return <Review key={preview.data.revision} id={id} preview={preview.data} close={close} />;
}

function Entries({
  items,
  selected,
  change,
}: {
  items: PrivacyItem[];
  selected: string[];
  change: (next: string[]) => void;
}) {
  const t = useT(privacyMessages);
  const format = useFormatter();
  const catalog = useFieldCatalog("contact");
  const ta = useT(activityMessages);
  const tm = useT(mailingMessages);
  function details({ kind, values: v }: PrivacyItem) {
    if (kind === "submission" || kind === "unverified" || kind === "event") {
      const answers = v.answers as { question: string; value: unknown }[];
      const heading =
        kind === "event"
          ? [v.title, v.session, v.state, v.name, v.email].filter(Boolean).join(" · ")
          : v.form;
      return [heading, ...answers.map((a) => [a.question, a.value].join(" · "))].join("\n");
    }
    if (kind === "email")
      return [ta(`direction_${v.direction as EmailDirection}`), ta(`status_${v.status as EmailStatus}`)].join(
        " · ",
      );
    if (kind === "mailing")
      return [
        tm(`rstatus_${v.status as MailingRecipientStatus}`),
        v.opened ? t("opened", { date: format.dateTime(String(v.opened)) }) : null,
        v.clicked ? t("clicked", { date: format.dateTime(String(v.clicked)) }) : null,
      ]
        .filter(Boolean)
        .join(" · ");
    if (kind === "affiliation")
      return [
        v.name,
        v.role,
        v.start ? format.date(String(v.start)) : null,
        v.end ? format.date(String(v.end)) : null,
      ]
        .filter(Boolean)
        .join(" · ");
    if (kind === "profile" || kind === "custom")
      return Object.entries(v)
        .map(([name, value]) => [name, value].join(" · "))
        .join("\n");
    return [v.title, v.body].filter(Boolean).join("\n");
  }
  return (
    <div className="min-w-0 divide-y rounded-md border">
      {items.map((item) => {
        const checked = selected.includes(item.key);
        const field = catalog.data?.fields.find((f) => f.key === item.key.replace(/^profile\./, ""));
        return (
          <Label key={item.key} className="flex cursor-pointer items-start gap-3 p-3 font-normal">
            <Checkbox
              checked={checked}
              onCheckedChange={(v) =>
                change(v ? [...selected, item.key] : selected.filter((key) => key !== item.key))
              }
            />
            <span className="min-w-0 space-y-1">
              <span className="block font-medium">
                {field?.label ?? t(item.kind)} {item.at ? format.dateTime(item.at) : null}
              </span>
              <span className="block text-muted-foreground whitespace-pre-wrap [overflow-wrap:anywhere]">
                {field ? (
                  <FieldValue field={field} plain value={Object.values(item.values)[0]} />
                ) : (
                  details(item)
                )}
              </span>
            </span>
          </Label>
        );
      })}
    </div>
  );
}

function Review({ id, preview, close }: { id: string; preview: PrivacyPreview; close: () => void }) {
  const t = useT(privacyMessages);
  const format = useFormatter();
  const navigate = useNavigate();
  const client = useQueryClient();
  const { revision, items } = preview;
  const [include, setInclude] = useState(() =>
    items
      .filter(
        (i) => i.kind === "profile" && !["profile.notes", "profile.tags", "profile.source"].includes(i.key),
      )
      .map((i) => i.key),
  );
  const [verified, setVerified] = useState<string[]>([]);
  const [action, setAction] = useState("anonymize");
  const [confirm, setConfirm] = useState(false);
  const matches = items.filter((i) => i.kind === "unverified");
  const base = `/contacts/${id}/privacy`;
  const download = useMutation({
    mutationFn: () => api.post<PersonalReport>(base + "/export", { revision, include }),
    onSuccess: (data) => {
      const link = document.createElement("a");
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }),
      );
      link.href = url;
      link.download = "contact-data.json";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast.success(t("downloaded"));
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
  const erase = useMutation({
    mutationFn: () => api.post(base + "/erase", { revision, action, confirm, verifiedSubmissions: verified }),
    onSuccess: async () => {
      close();
      toast.success(t(action === "delete" ? "deleted" : "anonymized"));
      await navigate({ to: "/contacts", ignoreBlocker: true });
      client.removeQueries({ queryKey: ["contacts"], type: "inactive" });
      await client.invalidateQueries();
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
  return (
    <Tabs defaultValue="export" className="min-w-0">
      <TabsList>
        <TabsTrigger value="export">{t("download")}</TabsTrigger>
        <TabsTrigger value="erase">{t("erase")}</TabsTrigger>
      </TabsList>
      <TabsContent value="export" className="grid min-w-0 gap-4 text-sm">
        <p>{t("review")}</p>
        {matches.length > 0 ? <p>{t("unverifiedHint")}</p> : null}
        <Entries items={items} selected={include} change={setInclude} />
        <Button
          className="sticky bottom-0 h-auto whitespace-normal"
          disabled={!include.length || download.isPending || erase.isPending}
          onClick={() => download.mutate()}
        >
          {t("downloadFile")}
        </Button>
      </TabsContent>
      <TabsContent value="erase" className="grid min-w-0 gap-4 text-sm">
        <p>{t("impact")}</p>
        <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 tabular-nums">
          <dt>{t("removeActivities")}</dt>
          <dd>{format.number(preview.activities)}</dd>
          <dt>{t("removeMail")}</dt>
          <dd>{format.number(preview.privateEmails)}</dd>
          <dt>{t("removeLinks")}</dt>
          <dd>{format.number(preview.links)}</dd>
        </dl>
        <p>
          <strong className="mb-1 flex justify-between gap-4 font-medium">
            {t("keepShared")} <span>{format.number(preview.sharedEmails)}</span>
          </strong>
          {t("keep")} {t("audit")}
        </p>
        {matches.length > 0 ? (
          <>
            <p>{t("unverifiedHint")}</p>
            <Entries
              items={matches}
              selected={verified}
              change={(keys) => {
                setVerified(keys);
                setConfirm(false);
              }}
            />
          </>
        ) : null}
        <RadioGroup
          value={action}
          onValueChange={(v) => {
            setAction(v);
            setConfirm(false);
          }}
          disabled={erase.isPending}
        >
          <Label>
            <RadioGroupItem value="anonymize" />
            {t("anonymize")}
          </Label>
          <p className="ml-6 text-muted-foreground">{t("totals")}</p>
          <Label>
            <RadioGroupItem value="delete" />
            {t("delete")}
          </Label>
        </RadioGroup>
        {preview.pendingMail ? (
          <p role="alert">{t("pending")}</p>
        ) : (
          <Label className="items-start leading-normal">
            <Checkbox checked={confirm} onCheckedChange={(v) => setConfirm(v === true)} />
            {t("confirm")}
          </Label>
        )}
        <Button
          variant="destructive"
          disabled={preview.pendingMail || !confirm || erase.isPending || download.isPending}
          onClick={() => erase.mutate()}
        >
          {t(action === "delete" ? "delete" : "anonymize")}
        </Button>
      </TabsContent>
    </Tabs>
  );
}
