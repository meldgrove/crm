import { useId, useState } from "react";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { RichTextEditor } from "@/components/rich-text-editor";
import { ConfirmDialog } from "@/components/records/confirm-dialog";
import { useMergeFieldOptions } from "@/modules/emails/compose";
import { useSenderAccounts, useTemplates } from "@/modules/emails/api";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { mailingMessages } from "../messages";

export type ContentDraft = {
  name: string;
  subject: string;
  bodyHtml: string;
  templateId: string | null;
  accountId: string | null;
  trackOpens: boolean;
  trackClicks: boolean;
};

export type FieldErrors = Record<string, string[]>;

/** True for a body without text or images (the editor's empty paragraph). */
export function isBlankHtml(html: string): boolean {
  if (/<img\b/i.test(html)) return false;
  return (
    html
      .replace(/<[^>]*>/g, "")
      .replace(/&nbsp;/g, " ")
      .trim() === ""
  );
}

/** The content step's own checks (the server checks merge fields when sending). */
export function contentErrors(
  draft: ContentDraft,
  t: (key: "nameRequired" | "subjectRequired" | "bodyRequired") => string,
): FieldErrors {
  const errors: FieldErrors = {};
  if (!draft.name.trim()) errors.name = [t("nameRequired")];
  if (!draft.subject.trim()) errors.subject = [t("subjectRequired")];
  if (isBlankHtml(draft.bodyHtml)) errors.bodyHtml = [t("bodyRequired")];
  return errors;
}

const errorsOf = (messages?: string[]) => messages?.map((message) => ({ message }));

/** Step 1: name, template, sender, subject, body with merge fields, tracking. */
export function ContentStep(props: {
  value: ContentDraft;
  onChange: (value: ContentDraft) => void;
  errors: FieldErrors;
}) {
  const t = useT(mailingMessages);
  const tc = useT(common);
  const ids = useId();
  const mergeFields = useMergeFieldOptions();
  const senders = useSenderAccounts();
  const templates = useTemplates({ pageSize: 200 });
  const [pendingTemplate, setPendingTemplate] = useState<string | null>(null);
  const { value, onChange, errors } = props;
  const set = <K extends keyof ContentDraft>(key: K, next: ContentDraft[K]) =>
    onChange({ ...value, [key]: next });

  const applyTemplate = (id: string) => {
    const template = templates.data?.items.find((item) => item.id === id);
    if (!template) return;
    onChange({ ...value, templateId: id, subject: template.subject, bodyHtml: template.bodyHtml });
  };
  const chooseTemplate = (id: string) => {
    if (id === "none") {
      set("templateId", null);
      return;
    }
    if (value.subject.trim() || !isBlankHtml(value.bodyHtml)) setPendingTemplate(id);
    else applyTemplate(id);
  };
  const senderItems = senders.data ?? [];
  const templateItems = templates.data?.items ?? [];

  return (
    <FieldGroup>
      <Field data-invalid={errors.name ? true : undefined}>
        <FieldLabel htmlFor={`${ids}-name`}>{t("name")}</FieldLabel>
        <Input
          id={`${ids}-name`}
          value={value.name}
          onChange={(event) => set("name", event.target.value)}
          maxLength={200}
          aria-invalid={errors.name ? true : undefined}
          aria-describedby={`${ids}-name-hint`}
        />
        <FieldDescription id={`${ids}-name-hint`}>{t("nameHint")}</FieldDescription>
        <FieldError errors={errorsOf(errors.name)} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        {templateItems.length > 0 ? (
          <Field>
            <FieldLabel htmlFor={`${ids}-template`}>{t("template")}</FieldLabel>
            <Select value={value.templateId ?? "none"} onValueChange={chooseTemplate}>
              <SelectTrigger id={`${ids}-template`} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">{t("noTemplate")}</SelectItem>
                {templateItems.map((template) => (
                  <SelectItem key={template.id} value={template.id}>
                    {template.category ? `${template.category} · ${template.name}` : template.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        ) : null}
        {senderItems.length > 0 ? (
          <Field data-invalid={errors.accountId ? true : undefined}>
            <FieldLabel htmlFor={`${ids}-sender`}>{t("sender")}</FieldLabel>
            <Select
              value={value.accountId ?? "default"}
              onValueChange={(next) => set("accountId", next === "default" ? null : next)}
            >
              <SelectTrigger id={`${ids}-sender`} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="default">{t("defaultSender")}</SelectItem>
                {senderItems.map((account) => (
                  <SelectItem key={account.id} value={account.id}>
                    {account.name} ({account.fromEmail})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <FieldError errors={errorsOf(errors.accountId)} />
          </Field>
        ) : null}
      </div>
      <Field data-invalid={errors.subject ? true : undefined}>
        <FieldLabel htmlFor={`${ids}-subject`}>{t("subject")}</FieldLabel>
        <Input
          id={`${ids}-subject`}
          value={value.subject}
          onChange={(event) => set("subject", event.target.value)}
          maxLength={500}
          aria-invalid={errors.subject ? true : undefined}
        />
        <FieldError errors={errorsOf(errors.subject)} />
      </Field>
      <Field data-invalid={errors.bodyHtml ? true : undefined}>
        <FieldLabel id={`${ids}-body-label`}>{t("body")}</FieldLabel>
        <RichTextEditor
          value={value.bodyHtml}
          onChange={(html) => set("bodyHtml", html)}
          mergeFields={mergeFields}
          placeholder={t("bodyPlaceholder")}
          aria-labelledby={`${ids}-body-label`}
          aria-describedby={`${ids}-body-hint`}
          invalid={Boolean(errors.bodyHtml)}
          minHeightClass="min-h-64"
        />
        <FieldDescription id={`${ids}-body-hint`}>{t("bodyHint")}</FieldDescription>
        <FieldError errors={errorsOf(errors.bodyHtml)} />
      </Field>
      <FieldSet>
        <FieldLegend variant="label">{t("tracking")}</FieldLegend>
        <Field orientation="horizontal">
          <Switch
            id={`${ids}-opens`}
            checked={value.trackOpens}
            onCheckedChange={(checked) => set("trackOpens", checked)}
          />
          <FieldContent>
            <FieldLabel htmlFor={`${ids}-opens`}>{t("trackOpens")}</FieldLabel>
            <FieldDescription>{t("trackOpensHint")}</FieldDescription>
          </FieldContent>
        </Field>
        <Field orientation="horizontal">
          <Switch
            id={`${ids}-clicks`}
            checked={value.trackClicks}
            onCheckedChange={(checked) => set("trackClicks", checked)}
          />
          <FieldContent>
            <FieldLabel htmlFor={`${ids}-clicks`}>{t("trackClicks")}</FieldLabel>
            <FieldDescription>{t("trackClicksHint")}</FieldDescription>
          </FieldContent>
        </Field>
      </FieldSet>
      <ConfirmDialog
        open={pendingTemplate !== null}
        onOpenChange={(open) => !open && setPendingTemplate(null)}
        title={t("replaceBodyTitle")}
        confirmLabel={tc("confirm")}
        onConfirm={() => {
          if (pendingTemplate) applyTemplate(pendingTemplate);
          setPendingTemplate(null);
        }}
      />
    </FieldGroup>
  );
}
