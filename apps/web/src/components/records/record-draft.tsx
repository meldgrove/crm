import { useEffect, useRef, type ReactNode, type Ref } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { RECORD_PATHS, type RecordType } from "@crm/shared/entities";
import { Button } from "@meldgrove/ui/button";
import { Spinner } from "@meldgrove/ui/spinner";
import { DraftConflict, useDraft } from "@/components/draft";
import { common } from "@/i18n/common";
import { useT } from "@/i18n";
import { ApiError, api, errorMessage } from "@/lib/api";
import { recordKeys, recordPath } from "@/lib/records";

/** Duplicate email and parent-cycle errors are field errors, even with status 409. */
export function isVersionConflict(error: unknown) {
  return error instanceof ApiError && error.status === 409 && !error.fields;
}

/** Keep the form paused until the saved record opens, or the save fails. */
export function useRecordDraft<R extends { id: string; version: number }, V extends object>(
  type: RecordType,
  record: R | undefined,
  read: (source?: R) => V,
  onReload?: () => Promise<R>,
) {
  const draft = useDraft(record, read, { versionOf: (source: R) => source.version, onReload });
  const navigate = useNavigate();
  const client = useQueryClient();
  const ref = useRef<HTMLFormElement>(null);
  const path = "/" + RECORD_PATHS[type];
  const errors = Object.fromEntries(
    Object.entries(draft.errors).map(([key, messages]) => [key, messages.join(" ")]),
  );
  const setErrors = (fields: Record<string, string>) =>
    draft.setErrors(Object.fromEntries(Object.entries(fields).map(([key, message]) => [key, [message]])));

  // Focus after React has enabled the fields again.
  useEffect(() => {
    const first = Object.keys(draft.errors)[0];
    if (first && !draft.saving)
      document.getElementById(`${type}-${first.replace(/^customFields\./, "custom-")}`)?.focus();
  }, [type, draft.errors, draft.saving]);

  async function save(body: Record<string, unknown>, success: string) {
    try {
      await draft.save(async () => {
        let id: string;
        if (record) {
          id = record.id;
          if (Object.keys(body).length)
            await api.patch(recordPath(type, id), { ...body, version: draft.version });
        } else {
          id = (await api.post<R>(path, body)).id;
        }
        toast.success(success);
        const refresh = client.invalidateQueries({ queryKey: recordKeys.all(type) });
        if (record) await refresh;
        // A slow reply must not take someone back to an editor they already left.
        if (ref.current) await navigate({ to: recordPath(type, id), ignoreBlocker: true });
      });
    } catch (error) {
      if (isVersionConflict(error)) draft.reject();
      else toast.error(errorMessage(error));
    }
  }

  return {
    initial: draft.initial,
    values: draft.values,
    prefill: draft.prefill,
    // Picker choices can arrive from a portal outside the disabled fieldset.
    setValues: (update: (current: V) => V) => {
      if (!draft.saving) draft.setValues(update);
    },
    errors,
    setErrors,
    save,
    form: {
      ref,
      back: record ? recordPath(type, record.id) : path,
      pending: draft.saving,
      onReload: draft.conflict ? draft.reload : undefined,
    },
  };
}

export function RecordForm({
  ref,
  back,
  pending,
  onReload,
  onSubmit,
  children,
}: {
  ref: Ref<HTMLFormElement>;
  back: string;
  pending: boolean;
  onReload?: () => Promise<void>;
  onSubmit: () => void;
  children: ReactNode;
}) {
  const t = useT(common);
  return (
    <form
      ref={ref}
      noValidate
      className="flex flex-col gap-6"
      onSubmit={(event) => {
        event.preventDefault();
        if (!pending && !onReload) onSubmit();
      }}
    >
      <fieldset disabled={pending} className="flex min-w-0 flex-col gap-6">
        {children}
      </fieldset>
      <div className="bg-background/95 sticky bottom-0 flex flex-wrap justify-end gap-2 border-t py-3 backdrop-blur">
        {onReload && !pending ? <DraftConflict onReload={onReload} /> : null}
        <Button asChild variant="outline">
          <Link to={back} disabled={pending}>
            {t("cancel")}
          </Link>
        </Button>
        <Button type="submit" disabled={pending || !!onReload}>
          {pending ? <Spinner /> : null}
          {pending ? t("saving") : t("save")}
        </Button>
      </div>
    </form>
  );
}
