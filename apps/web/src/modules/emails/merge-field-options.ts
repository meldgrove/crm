import { useMemo } from "react";
import { MERGE_FIELDS } from "@crm/shared/api/email-merge";
import type { MergeFieldOption } from "@/components/rich-text-editor";
import { useLocale } from "@/i18n";

/** The merge fields for the editor's insert menu, labelled in the current language. */
export function useMergeFieldOptions(): MergeFieldOption[] {
  const locale = useLocale();
  return useMemo(
    () =>
      MERGE_FIELDS.map((field) => ({
        key: field.key,
        label: field.label[locale],
        group: field.key.split(".")[0],
      })),
    [locale],
  );
}
