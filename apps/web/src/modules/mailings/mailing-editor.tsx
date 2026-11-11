import { useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { Check, ChevronLeft, ChevronRight, Save, Share2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import type { Mailing, MailingAudiencePreview, MailingPatch } from "@crm/shared/api/mailings";
import { Page, PageHeader } from "@/components/layout/page";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import { ConfirmDialog } from "@/components/records/confirm-dialog";
import { useDebounced, useFieldCatalog } from "@/components/records/hooks";
import { ShareDialog } from "@/components/records/share-dialog";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { ApiError, api, errorMessage } from "@/lib/api";
import { cn } from "@/lib/utils";
import { mailingKeys, useAudiencePreview, useCreateMailing, useDeleteMailing, useUpdateMailing } from "./api";
import { audienceFromDraft, draftFromAudience, type AudienceDraft } from "./audience-draft";
import { AudienceStep } from "./components/audience-step";
import { ContentStep, contentErrors, type ContentDraft, type FieldErrors } from "./components/content-step";
import { ReviewStep } from "./components/review-step";
import { MailingStatusBadge } from "./components/status-badge";
import { mailingMessages } from "./messages";

export const MAILING_STEPS = ["content", "audience", "review"] as const;
export type MailingStep = (typeof MAILING_STEPS)[number];

function contentFrom(mailing: Mailing | undefined): ContentDraft {
  return {
    name: mailing?.name ?? "",
    subject: mailing?.subject ?? "",
    bodyHtml: mailing?.bodyHtml ?? "",
    templateId: mailing?.template?.id ?? null,
    accountId: mailing?.account?.id ?? null,
    trackOpens: mailing?.trackOpens ?? false,
    trackClicks: mailing?.trackClicks ?? false,
  };
}

/** The changed fields of the content step, for a PATCH. */
function contentPatch(draft: ContentDraft, mailing: Mailing): MailingPatch {
  const saved = contentFrom(mailing);
  const patch: MailingPatch = {};
  if (draft.name.trim() !== saved.name) patch.name = draft.name.trim();
  if (draft.subject !== saved.subject) patch.subject = draft.subject;
  if (draft.bodyHtml !== saved.bodyHtml) patch.bodyHtml = draft.bodyHtml;
  if (draft.templateId !== saved.templateId) patch.templateId = draft.templateId;
  if (draft.accountId !== saved.accountId) patch.accountId = draft.accountId;
  if (draft.trackOpens !== saved.trackOpens) patch.trackOpens = draft.trackOpens;
  if (draft.trackClicks !== saved.trackClicks) patch.trackClicks = draft.trackClicks;
  return patch;
}

function StepNav(props: {
  step: MailingStep;
  reachable: MailingStep[];
  onStep: (step: MailingStep) => void;
}) {
  const t = useT(mailingMessages);
  const current = MAILING_STEPS.indexOf(props.step);
  return (
    <nav aria-label={t("steps")}>
      <ol className="flex flex-wrap items-center gap-2 text-sm">
        {MAILING_STEPS.map((step, index) => {
          const active = step === props.step;
          const done = index < current;
          const canGo = !active && index < current && props.reachable.includes(step);
          const content = (
            <>
              <span
                className={cn(
                  "flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-medium",
                  active && "bg-primary text-primary-foreground border-primary",
                  done && "bg-muted",
                )}
                aria-hidden
              >
                {done ? <Check className="size-3.5" /> : index + 1}
              </span>
              <span className={cn(active ? "font-medium" : "text-muted-foreground")}>
                {t(`step_${step}`)}
              </span>
            </>
          );
          return (
            <li key={step} className="flex items-center gap-2">
              {index > 0 ? <ChevronRight className="text-muted-foreground size-4" aria-hidden /> : null}
              {canGo ? (
                <button
                  type="button"
                  className="focus-visible:ring-ring/50 flex items-center gap-2 rounded-md px-1 outline-none hover:underline focus-visible:ring-[3px]"
                  onClick={() => props.onStep(step)}
                >
                  {content}
                </button>
              ) : (
                <span className="flex items-center gap-2 px-1" aria-current={active ? "step" : undefined}>
                  {content}
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

/**
 * Writes a draft in three steps: Content (subject, body, template, sender,
 * tracking), Audience (who receives it, with live counts) and Review
 * (preview, test copy, send now or schedule). The draft is created when the
 * first step is done and saved whenever a step is left forward.
 */
export function MailingEditor(props: {
  mailing?: Mailing;
  step: MailingStep;
  onStep: (step: MailingStep) => void;
}) {
  const { mailing } = props;
  const t = useT(mailingMessages);
  const tc = useT(common);
  const navigate = useNavigate();
  const remove = useDeleteMailing();
  const [dialog, setDialog] = useState<"share" | "delete" | null>(null);
  const queryClient = useQueryClient();
  const catalog = useFieldCatalog("contact");
  const fields = useMemo(() => catalog.data?.fields ?? [], [catalog.data]);
  const [content, setContent] = useState<ContentDraft>(() => contentFrom(mailing));
  const [audience, setAudience] = useState<AudienceDraft>(() =>
    draftFromAudience(mailing?.audience ?? null, mailing?.audienceLabel ?? null),
  );
  const [errors, setErrors] = useState<FieldErrors>({});
  const [audienceError, setAudienceError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const create = useCreateMailing();
  const update = useUpdateMailing(mailing?.id ?? "");
  const step: MailingStep = mailing ? props.step : "content";
  const apiAudience = useMemo(() => audienceFromDraft(audience, fields), [audience, fields]);
  const debouncedAudience = useDebounced(apiAudience, 400);
  const preview = useAudiencePreview(
    mailing?.id ?? "",
    debouncedAudience,
    Boolean(mailing) && step !== "content",
  );

  const fail = (error: unknown) => {
    if (error instanceof ApiError && error.fields) {
      setErrors(error.fields);
      if (error.fields.audience) setAudienceError(error.fields.audience.join(" "));
    }
    toast.error(errorMessage(error));
  };

  /** Saves the content step; false when something is missing or the server refused it. */
  const saveContent = async (): Promise<boolean> => {
    const problems = contentErrors(content, t);
    setErrors(problems);
    if (Object.keys(problems).length > 0) return false;
    try {
      if (!mailing) {
        const created = await create.mutateAsync({ ...content, name: content.name.trim() });
        toast.success(t("draftCreated"));
        void navigate({ to: "/mailings/$id", params: { id: created.id }, search: { step: "audience" } });
        return false;
      }
      const patch = contentPatch(content, mailing);
      if (Object.keys(patch).length > 0) await update.mutateAsync(patch);
      return true;
    } catch (error) {
      fail(error);
      return false;
    }
  };

  /** Saves the audience after checking it has recipients. */
  const saveAudience = async (requireRecipients: boolean): Promise<boolean> => {
    if (!mailing) return false;
    setAudienceError(null);
    if (!apiAudience) {
      if (requireRecipients) setAudienceError(t("audienceRequired"));
      return !requireRecipients;
    }
    try {
      if (requireRecipients) {
        const counts = await queryClient.fetchQuery({
          queryKey: mailingKeys.audience(mailing.id, apiAudience),
          queryFn: () =>
            api.post<MailingAudiencePreview>(`/mailings/${mailing.id}/audience-preview`, {
              audience: apiAudience,
            }),
        });
        if (counts.recipients === 0) {
          setAudienceError(t("recipientsNone"));
          return false;
        }
      }
      if (JSON.stringify(apiAudience) !== JSON.stringify(mailing.audience)) {
        await update.mutateAsync({ audience: apiAudience });
      }
      return true;
    } catch (error) {
      fail(error);
      return false;
    }
  };

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
    } finally {
      setBusy(false);
    }
  };

  const next = () =>
    run(async () => {
      if (step === "content" && (await saveContent())) props.onStep("audience");
      if (step === "audience" && (await saveAudience(true))) props.onStep("review");
    });
  const saveDraft = () =>
    run(async () => {
      const saved = step === "content" ? await saveContent() : await saveAudience(false);
      if (saved) toast.success(t("draftSaved"));
    });
  const back = () =>
    run(async () => {
      if (step === "audience") await saveAudience(false);
      props.onStep(step === "review" ? "audience" : "content");
    });

  const reachable: MailingStep[] = mailing
    ? ["content", "audience", ...(mailing.audience ? (["review"] as const) : [])]
    : ["content"];

  return (
    <Page className="max-w-5xl">
      <PageHeader
        title={mailing ? mailing.name : t("newTitle")}
        description={mailing ? <MailingStatusBadge status={mailing.status} /> : undefined}
        actions={
          mailing ? (
            <>
              <Button variant="outline" size="sm" onClick={() => setDialog("share")}>
                <Share2 />
                {tc("share")}
              </Button>
              {mailing.access === "manage" ? (
                <Button
                  variant="outline"
                  size="sm"
                  className="text-destructive"
                  onClick={() => setDialog("delete")}
                >
                  <Trash2 />
                  {tc("delete")}
                </Button>
              ) : null}
            </>
          ) : undefined
        }
      />
      <StepNav step={step} reachable={reachable} onStep={props.onStep} />
      <h2 className="sr-only">
        {t(`step_${step}`)} ({t("stepOf", { number: MAILING_STEPS.indexOf(step) + 1 })})
      </h2>
      {step === "content" ? (
        <Card>
          <CardContent>
            <ContentStep value={content} onChange={setContent} errors={errors} />
          </CardContent>
        </Card>
      ) : null}
      {step === "audience" && mailing ? (
        <Card>
          <CardContent>
            <AudienceStep
              value={audience}
              onChange={(value) => {
                setAudience(value);
                setAudienceError(null);
              }}
              fields={fields}
              complete={apiAudience !== null}
              preview={preview}
              error={audienceError}
            />
          </CardContent>
        </Card>
      ) : null}
      {step === "review" && mailing ? (
        <ReviewStep
          mailing={mailing}
          audience={preview.data}
          onSent={() => {
            void queryClient.invalidateQueries({ queryKey: mailingKeys.detail(mailing.id) });
            void navigate({ to: "/mailings/$id", params: { id: mailing.id }, search: {} });
          }}
        />
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          {step !== "content" ? (
            <Button type="button" variant="outline" disabled={busy} onClick={() => void back()}>
              <ChevronLeft />
              {t("back")}
            </Button>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-2">
          {step !== "review" && mailing ? (
            <Button type="button" variant="outline" disabled={busy} onClick={() => void saveDraft()}>
              <Save />
              {t("saveDraft")}
            </Button>
          ) : null}
          {step !== "review" ? (
            <Button type="button" disabled={busy} onClick={() => void next()}>
              {busy ? <Spinner /> : null}
              {t("next")}
              <ChevronRight />
            </Button>
          ) : null}
        </div>
      </div>
      {mailing ? (
        <>
          <ShareDialog
            entityType="mailing"
            ids={[mailing.id]}
            name={mailing.name}
            open={dialog === "share"}
            onOpenChange={(open) => setDialog(open ? "share" : null)}
          />
          <ConfirmDialog
            open={dialog === "delete"}
            onOpenChange={(open) => setDialog(open ? "delete" : null)}
            title={t("deleteTitle", { name: mailing.name })}
            description={t("deleteText")}
            confirmLabel={tc("delete")}
            destructive
            onConfirm={async () => {
              try {
                await remove.mutateAsync(mailing.id);
                toast.success(t("deleted"));
                void navigate({ to: "/mailings" });
              } catch (error) {
                toast.error(errorMessage(error));
                throw error;
              }
            }}
          />
        </>
      ) : null}
    </Page>
  );
}
