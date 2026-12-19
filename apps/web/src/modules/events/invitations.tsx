import { useState } from "react";
import { MailPlus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@meldgrove/ui/button";
import { Input } from "@meldgrove/ui/input";
import { Textarea } from "@meldgrove/ui/textarea";
import { NativeSelect } from "@meldgrove/ui/native-select";
import type { InvitationRow, BulkRequest } from "@crm/shared/api/events";
import { SearchCombobox } from "@/components/records/pickers";
import { useFormatter } from "@/hooks/use-me";
import { api, errorMessage } from "@/lib/api";
import type { Ref } from "@/lib/records";
import { useUnsavedChanges } from "@/lib/unsaved";
import { useSegmentChoices } from "@/modules/segments/use-segment-choices";
import { useEventsT } from "./messages";
import { readAddresses } from "./invitation-import";

function SegmentField({
  value,
  onChange,
  disabled,
}: {
  value: Ref | null;
  onChange: (v: Ref | null) => void;
  disabled: boolean;
}) {
  const t = useEventsT();
  const { choices, search } = useSegmentChoices();
  const format = useFormatter();
  return (
    <SearchCombobox
      {...search}
      aria-label={t("segment")}
      value={value}
      onChange={onChange}
      disabled={disabled}
      items={choices.map((s) => ({ id: s.id, label: s.name, detail: format.number(s.memberCount) }))}
    />
  );
}

type InvitationProps = {
  session: string;
  revision: number;
  canInviteSegments: boolean;
  refresh: () => Promise<void>;
};
export function Invitations(props: InvitationProps) {
  const t = useEventsT();
  const [open, setOpen] = useState(false);
  if (open) return <InvitationForm {...props} close={() => setOpen(false)} />;
  return (
    <Button className="justify-self-start" variant="outline" onClick={() => setOpen(true)}>
      <MailPlus />
      {t("invite")}
    </Button>
  );
}

function InvitationForm({
  session,
  revision,
  canInviteSegments,
  refresh,
  close,
}: InvitationProps & { close: () => void }) {
  const t = useEventsT();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [segmentMode, setSegmentMode] = useState(false);
  const [segment, setSegment] = useState<Ref | null>(null);
  const [addresses, setAddresses] = useState("");
  const [file, setFile] = useState<File>();
  const [review, setPreview] = useState<{ rows: InvitationRow[]; revision: number }>();
  // Keep the address list when a background refresh finds an edited session.
  // Never send a preview that was prepared against different session details.
  const preview = review?.revision === revision ? review.rows : undefined;
  useUnsavedChanges(Boolean(addresses || file || segment));
  const endpoint = "/events/invite/" + session + "/bulk";
  const ready = preview?.filter((row) => row.status === "ready").map((row) => row.email) ?? [];
  async function process(action: "preview" | "send") {
    if (pending) return;
    setPending(true);
    setMessage("");
    try {
      const body: BulkRequest =
        action === "send"
          ? { action, revision, emails: ready, ...(segmentMode && segment ? { segmentId: segment.id } : {}) }
          : segmentMode && segment
            ? { action, revision, segmentId: segment.id }
            : { action, revision, emails: await readAddresses(t, addresses, file) };
      const { rows, queued } = await api.post<{ rows: InvitationRow[]; queued: number }>(endpoint, body);
      if (action === "preview") setPreview({ rows, revision });
      else {
        toast.success(t("sentCount", { count: queued }));
        close();
        await refresh();
      }
    } catch (error) {
      setMessage(errorMessage(error));
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="grid min-w-0 gap-4 rounded-lg bg-muted/50 p-4">
      <header className="flex items-center justify-between gap-2">
        <h3 className="font-medium">{t(preview ? "review" : "invite")}</h3>
        <Button size="sm" variant="ghost" disabled={pending} onClick={close}>
          {t("close")}
        </Button>
      </header>
      <form
        hidden={!!preview}
        className={preview ? "hidden" : "grid min-w-0 gap-3 text-sm"}
        onSubmit={(e) => {
          e.preventDefault();
          void process("preview");
        }}
      >
        {review && !preview && <p role="status">{t("changed")}</p>}
        {canInviteSegments && (
          <NativeSelect
            wrapperClassName="w-full"
            aria-label={t("invite")}
            disabled={pending}
            value={segmentMode ? "segment" : "manual"}
            onChange={(e) => {
              setSegmentMode(e.target.value === "segment");
              setMessage("");
            }}
          >
            <option value="manual">{t("manual")}</option>
            <option value="segment">{t("segment")}</option>
          </NativeSelect>
        )}
        {segmentMode && <SegmentField value={segment} onChange={setSegment} disabled={pending} />}
        <div hidden={segmentMode} className={segmentMode ? "hidden" : "grid min-w-0 gap-3"}>
          <label className="grid min-w-0 gap-1.5 font-medium">
            {t("addresses")}
            <Textarea
              value={addresses}
              onChange={(e) => setAddresses(e.target.value)}
              rows={3}
              disabled={pending}
              placeholder={t("placeholder")}
            />
          </label>
          <label className="grid min-w-0 gap-1.5 font-medium">
            {t("upload")}
            <Input
              type="file"
              accept=".csv,text/csv"
              className="text-sm"
              disabled={pending}
              onChange={(e) => setFile(e.target.files?.[0])}
            />
          </label>
          <p className="text-muted-foreground">{t("csvHint")}</p>
        </div>
        <Button
          className="justify-self-start"
          variant="outline"
          disabled={pending || (segmentMode && !segment)}
        >
          {t("preview")}
        </Button>
      </form>
      {preview && (
        <>
          <div role="status" className="text-sm">
            {segmentMode && <p className="font-medium wrap-anywhere">{segment?.label}</p>}
            <p>{t("reviewCounts", { ready: ready.length, skipped: preview.length - ready.length })}</p>
            <p className="text-muted-foreground">{t("reviewHint")}</p>
          </div>
          <ul className="max-h-64 divide-y overflow-y-auto rounded-lg border bg-background px-3 text-sm">
            {preview.map((row, i) => (
              <li key={i} className="flex flex-wrap items-baseline justify-between gap-x-3 py-2">
                <span className="wrap-anywhere">{row.email || t("missing")}</span>
                <span className={row.status === "ready" ? "font-medium" : "text-muted-foreground"}>
                  {t(row.status)}
                </span>
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap gap-2">
            <Button disabled={pending || !ready.length} onClick={() => void process("send")}>
              {t("queue", { count: ready.length })}
            </Button>
            <Button
              variant="outline"
              disabled={pending}
              onClick={() => {
                setPreview(undefined);
                setMessage("");
              }}
            >
              {t("editList")}
            </Button>
          </div>
        </>
      )}
      {message && (
        <p role="alert" className="text-sm text-destructive wrap-anywhere">
          {message}
        </p>
      )}
    </div>
  );
}
