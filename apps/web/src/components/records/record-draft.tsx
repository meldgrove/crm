import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { Button } from "@meldgrove/ui/button";
import { Spinner } from "@meldgrove/ui/spinner";
import { DraftConflict, useDraft } from "@/components/draft";
import { common } from "@/i18n/common";
import { useT } from "@/i18n";
import { ApiError } from "@/lib/api";

/** Duplicate email and parent-cycle errors are field errors, even with status 409. */
export function isVersionConflict(error: unknown) {
  return error instanceof ApiError && error.status === 409 && !error.fields;
}

/** The draft of a record with a version (`useDraft`); its field errors are one text each. */
export function useRecordDraft<R extends { version: number }, V extends object>(
  record: R | undefined,
  read: (source?: R) => V,
  onReload?: () => Promise<R>,
) {
  const draft = useDraft(record, read, { versionOf: (source: R) => source.version, onReload });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const reload = async () => {
    await draft.reload();
    setErrors({});
  };
  return { ...draft, errors, setErrors, reload };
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
      {onReload && !pending ? <DraftConflict onReload={onReload} /> : null}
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
