import { useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { Check, ChevronLeft, ChevronRight, Save, Share2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import type { Mailing, MailingAudiencePreview, MailingPatch } from "@crm/shared/api/mailings";
import { Page, PageHeader } from "@meldgrove/ui/page";
import { Alert, AlertDescription } from "@meldgrove/ui/alert";
import { Button } from "@meldgrove/ui/button";
import { Card, CardContent } from "@meldgrove/ui/card";
import { Spinner } from "@meldgrove/ui/spinner";
import { ConfirmDialog } from "@meldgrove/ui/confirm-dialog";
import { useDebounced, useFieldCatalog } from "@/components/records/hooks";
import { DraftConflict } from "@/components/draft";
import { isVersionConflict } from "@/components/records/record-draft";
import { ShareDialog } from "@/components/records/share-dialog";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { ApiError, api, errorMessage } from "@/lib/api";
import { useUnsavedChanges } from "@/lib/unsaved";
import { useSegment } from "@/modules/segments/api";
import { cn } from "@meldgrove/ui/utils";
import { mailingKeys, useAudiencePreview, useCreateMailing, useDeleteMailing, useUpdateMailing } from "./api";
import { audienceFromDraft, countedAudience, draftFromAudience, type AudienceDraft } from "./audience-draft";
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

/**
 * What is being edited, and the saved version it started from. Changes are
 * found by comparing with `base`, not with the mailing as it is now: otherwise
 * text that a colleague saved meanwhile would look like an edit and be undone.
 */
type Draft = { base: Mailing | undefined; content: ContentDraft; audience: AudienceDraft };

function draftOf(mailing: Mailing | undefined, segmentId?: string): Draft {
  return {
    base: mailing,
    content: contentFrom(mailing),
    audience: draftFromAudience(
      mailing ? mailing.audience : segmentId ? { kind: "segment", segmentId } : null,
    ),
  };
}

/** The changed fields of the content step, for a PATCH. */
function contentPatch(draft: ContentDraft, mailing: Mailing | undefined): MailingPatch {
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
 * first step is done and saved whenever a step is left forward. Without
 * edits the page follows what others save; with edits it keeps them and
 * offers the newer draft.
 */
export function MailingEditor(props: {
  mailing?: Mailing;
  initialSegmentId?: string;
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
  const [draft, setDraft] = useState(() => draftOf(mailing, props.initialSegmentId));
  const [rejected, setRejected] = useState(false);
  const { base, content, audience } = draft;
  const segmentId = base ? null : audience.segmentId;
  const segment = useSegment(segmentId);
  const segmentUnavailable = segment.isError || !!segment.data?.filterProblem;
  const [errors, setErrors] = useState<FieldErrors>({});
  const [audienceError, setAudienceError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const create = useCreateMailing();
  const update = useUpdateMailing(mailing?.id ?? "");
  const step: MailingStep = mailing ? props.step : "content";
  const apiAudience = useMemo(() => audienceFromDraft(audience, fields), [audience, fields]);
  const counted = useMemo(() => countedAudience(audience, fields), [audience, fields]);
  const debouncedAudience = useDebounced(counted, 400);

  // The latest saved version this page knows; a slow answer may still bring an older one.
  const saved = base && mailing && base.updatedAt > mailing.updatedAt ? base : mailing;
  const preview = useAudiencePreview(
    mailing?.id ?? "",
    step === "review" ? (saved?.audience ?? null) : debouncedAudience,
    Boolean(mailing) && step !== "content",
  );

  const baseAudience = draftFromAudience(base?.audience ?? null);
  const audienceChanged =
    JSON.stringify(apiAudience ?? audience) !==
    JSON.stringify(audienceFromDraft(baseAudience, fields) ?? baseAudience);
  const audienceIncomplete = audienceChanged && audience.kind !== null && !apiAudience;
  const patch = contentPatch(content, base);
  const contentChanged = Object.keys(patch).length > 0;
  if (audienceChanged && apiAudience) patch.audience = apiAudience;
  // A segment supplied by the link is a starting value, not an unsaved edit.
  const edited = contentChanged || (!!base && audienceChanged);

  useUnsavedChanges(edited);

  const newer = saved !== undefined && base !== undefined && saved.updatedAt > base.updatedAt;
  if (newer && !edited && !rejected) setDraft(draftOf(saved));
  const conflict = !busy && (rejected || (newer && edited));

  const loadNewer = async () => {
    if (!mailing) return;
    setDraft(
      draftOf(
        await queryClient.fetchQuery({
          queryKey: mailingKeys.detail(mailing.id),
          queryFn: () => api.get<Mailing>(`/mailings/${mailing.id}`),
          staleTime: 0,
        }),
      ),
    );
    setRejected(false);
    setErrors({});
    setAudienceError(null);
  };

  const fail = (error: unknown) => {
    if (isVersionConflict(error)) {
      setRejected(true);
      return;
    }
    if (error instanceof ApiError && error.fields) {
      setErrors(error.fields);
      if (error.fields.audience) setAudienceError(error.fields.audience.join(" "));
    }
    toast.error(errorMessage(error));
  };

  /**
   * Saves every change of both steps. An incomplete audience can't be saved;
   * the answer says so, as nobody may take it for saved.
   */
  const save = async (): Promise<"saved" | "incomplete" | "failed"> => {
    if (step === "content" || contentChanged) {
      const problems = contentErrors(content, t);
      setErrors(problems);
      const [problem] = Object.values(problems);
      if (problem) {
        if (step !== "content") toast.error(problem.join(" "));
        return "failed";
      }
    }
    try {
      if (!base) {
        const created = await create.mutateAsync({
          ...content,
          name: content.name.trim(),
          ...(apiAudience ? { audience: apiAudience } : {}),
        });
        toast.success(t("draftCreated"));
        void navigate({
          to: "/mailings/$id",
          params: { id: created.id },
          search: { step: "audience" },
          ignoreBlocker: true,
        });
        return "failed";
      }
      if (Object.keys(patch).length > 0) {
        const result = await update.mutateAsync({ ...patch, expectedUpdatedAt: base.updatedAt });
        // Keep what was typed or chosen while the request ran.
        setDraft((current) => ({
          base: result,
          content: current.content === content ? contentFrom(result) : current.content,
          audience: current.audience,
        }));
      }
      return audienceIncomplete ? "incomplete" : "saved";
    } catch (error) {
      fail(error);
      return "failed";
    }
  };

  /** Whether the audience is complete and has recipients; says what is missing. */
  const checkAudience = async (): Promise<boolean> => {
    if (!mailing) return false;
    setAudienceError(null);
    if (!apiAudience) {
      setAudienceError(audience.kind ? t(`incomplete_${audience.kind}`) : t("audienceRequired"));
      return false;
    }
    try {
      const counts = await queryClient.fetchQuery({
        queryKey: mailingKeys.audience(mailing.id, apiAudience),
        queryFn: () =>
          api.post<MailingAudiencePreview>(`/mailings/${mailing.id}/audience-preview`, {
            audience: apiAudience,
          }),
      });
      if (counts.recipients === 0) setAudienceError(t("recipientsNone"));
      return counts.recipients > 0;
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
      if (step === "content" && (await save()) !== "failed") props.onStep("audience");
      if (step === "audience" && (await checkAudience()) && (await save()) === "saved") {
        props.onStep("review");
      }
    });
  const saveDraft = () =>
    run(async () => {
      const result = await save();
      if (result === "saved") toast.success(t("draftSaved"));
      if (result === "incomplete") toast.warning(t("audienceNotSaved"));
    });
  const back = () =>
    run(async () => {
      if (step === "audience" && !conflict && (await save()) === "incomplete") {
        toast.warning(t("audienceNotSaved"));
      }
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
      {segmentId ? (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="font-medium">{t("audience")}</span>
          <span className="min-w-0 break-words">
            {segmentUnavailable ? t("segmentUnavailable") : (segment.data?.name ?? tc("loading"))}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => setDraft((current) => ({ ...current, audience: draftFromAudience(null) }))}
          >
            {tc("remove")}
          </Button>
        </div>
      ) : null}
      <h2 className="sr-only">
        {t(`step_${step}`)} ({t("stepOf", { number: MAILING_STEPS.indexOf(step) + 1 })})
      </h2>
      {step === "content" ? (
        <Card>
          <CardContent>
            <ContentStep
              value={content}
              onChange={(value) => setDraft((current) => ({ ...current, content: value }))}
              errors={errors}
            />
          </CardContent>
        </Card>
      ) : null}
      {step === "audience" && mailing ? (
        <Card>
          <CardContent>
            <AudienceStep
              value={audience}
              onChange={(value) => {
                setDraft((current) => ({ ...current, audience: value }));
                setAudienceError(null);
              }}
              fields={fields}
              complete={counted !== null}
              preview={preview}
              error={audienceError}
            />
          </CardContent>
        </Card>
      ) : null}
      {step === "review" && mailing && saved ? (
        <ReviewStep
          mailing={saved}
          audience={preview}
          onStale={() => queryClient.invalidateQueries({ queryKey: mailingKeys.detail(mailing.id) })}
          onSent={() => {
            void queryClient.invalidateQueries({ queryKey: mailingKeys.detail(mailing.id) });
            void navigate({ to: "/mailings/$id", params: { id: mailing.id }, search: {} });
          }}
        />
      ) : null}
      {step === "review" && edited ? (
        <Alert>
          <AlertDescription>{t("unsavedInReview")}</AlertDescription>
        </Alert>
      ) : null}
      {conflict ? <DraftConflict onReload={loadNewer} /> : null}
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
            <Button
              type="button"
              variant="outline"
              disabled={busy || conflict}
              onClick={() => void saveDraft()}
            >
              <Save />
              {t("saveDraft")}
            </Button>
          ) : null}
          {step !== "review" ? (
            <Button
              type="button"
              disabled={busy || conflict || (!!segmentId && (segmentUnavailable || segment.isPending))}
              onClick={() => void next()}
            >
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
                void navigate({ to: "/mailings", ignoreBlocker: true });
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
