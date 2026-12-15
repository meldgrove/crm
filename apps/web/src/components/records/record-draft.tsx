import { useCallback, useState } from "react";
import { Link } from "@tanstack/react-router";
import { toast } from "sonner";
import { Alert, AlertDescription } from "@meldgrove/ui/alert";
import { Button } from "@meldgrove/ui/button";
import { Spinner } from "@meldgrove/ui/spinner";
import { common } from "@/i18n/common";
import { useT } from "@/i18n";
import { ApiError, errorMessage } from "@/lib/api";
import { sameValues, useUnsavedChanges } from "@/lib/unsaved";
import { recordMessages } from "./messages";

/** Duplicate email and parent-cycle errors are field errors, even with status 409. */
export function isVersionConflict(error: unknown) {
  return error instanceof ApiError && error.status === 409 && !error.fields;
}

/** Keep original values and version together. The parent keys the form by record ID. */
export function useRecordDraft<R extends { version: number }, V>(
  record: R | undefined,
  read: (source?: R) => V,
  onReload?: () => Promise<R>,
) {
  const snapshot = (source?: R) => {
    const values = read(source);
    return { initial: source ? values : undefined, start: values, values, version: source?.version };
  };
  const [draft, setDraft] = useState(() => snapshot(record));
  const [rejected, setRejected] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const newer = record && draft.version !== undefined && record.version > draft.version;
  if (newer && draft.values === draft.initial && !rejected) setDraft(snapshot(record));

  useUnsavedChanges(!sameValues(draft.values, draft.start));

  /** Values the page fills in itself, such as the organization a new deal was started from. */
  const prefill = useCallback((change: (current: V) => V) => {
    setDraft((current) => ({
      ...current,
      start: change(current.start),
      values: change(current.values),
    }));
  }, []);
  const setValues = useCallback((update: (current: V) => V) => {
    setDraft((current) => ({ ...current, values: update(current.values) }));
  }, []);
  const conflict = Boolean(newer || rejected);
  const reload = async () => {
    if (!onReload) return;
    const fresh = await onReload();
    setDraft(snapshot(fresh));
    setRejected(false);
    setErrors({});
  };
  return {
    ...draft,
    setValues,
    prefill,
    errors,
    setErrors,
    conflict,
    reject: () => setRejected(true),
    reload,
  };
}

export function RecordConflict({ onReload }: { onReload: () => Promise<unknown> }) {
  const t = useT(recordMessages);
  const [pending, setPending] = useState(false);
  const reload = async () => {
    setPending(true);
    try {
      await onReload();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setPending(false);
    }
  };
  return (
    <Alert variant="destructive">
      <AlertDescription className="flex flex-wrap items-center gap-2">
        {t("conflict")}
        <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => void reload()}>
          {t("reload")}
        </Button>
      </AlertDescription>
    </Alert>
  );
}

/** Keep the warning in view even when Save was clicked near the bottom of a long form. */
export function RecordFormActions({
  back,
  pending,
  onReload,
}: {
  back: string;
  pending: boolean;
  onReload?: () => Promise<void>;
}) {
  const t = useT(common);
  return (
    <div className="bg-background/95 sticky bottom-0 flex flex-wrap justify-end gap-2 border-t py-3 backdrop-blur">
      {onReload && !pending ? <RecordConflict onReload={onReload} /> : null}
      <Button asChild variant="outline">
        <Link to={back}>{t("cancel")}</Link>
      </Button>
      <Button type="submit" disabled={pending || !!onReload}>
        {pending ? <Spinner /> : null}
        {pending ? t("saving") : t("save")}
      </Button>
    </div>
  );
}
