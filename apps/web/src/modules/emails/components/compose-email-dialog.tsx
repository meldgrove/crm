import { useCallback, useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Send, TriangleAlert } from "lucide-react";
import { MERGE_FIELDS } from "@crm/shared/api/email-merge";
import type { SendEmailResult } from "@crm/shared/api/email";
import type { EmailPreview } from "@crm/shared/api/email-templates";
import { RichTextEditor, type MergeFieldOption } from "@/components/rich-text-editor";
import { ConfirmDialog } from "@meldgrove/ui/confirm-dialog";
import { Alert, AlertDescription, AlertTitle } from "@meldgrove/ui/alert";
import { Button } from "@meldgrove/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@meldgrove/ui/dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "@meldgrove/ui/field";
import { Input } from "@meldgrove/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@meldgrove/ui/select";
import { Spinner } from "@meldgrove/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@meldgrove/ui/tabs";
import { LoadingState } from "@meldgrove/ui/states";
import { ApiError, errorMessage } from "@/lib/api";
import { useLocale, useT } from "@/i18n";
import { common } from "@/i18n/common";
import { useUnsavedChanges } from "@/lib/unsaved";
import { usePreview, useRecipientSuggestions, useSendEmail, useSenderAccounts, useTemplates } from "../api";
import { messages } from "../messages";
import { EmailFrame } from "./email-frame";
import { RecipientInput, type Recipient } from "./recipient-input";

/** A recipient to start with: a contact (with its address) or an address. */
export type ComposeRecipient = { contactId?: string | null; email: string; name?: string | null };

export type ComposeEmailOptions = {
  to?: ComposeRecipient[];
  cc?: ComposeRecipient[];
  subject?: string;
  bodyHtml?: string;
  /** Answer to a logged email (keeps the thread). */
  inReplyToEmailId?: string | null;
};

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

const toRecipient = (recipient: ComposeRecipient, index: number): Recipient => ({
  key: `initial-${index}-${recipient.email}`,
  contactId: recipient.contactId ?? null,
  email: recipient.email.toLowerCase(),
  name: recipient.name ?? null,
  suppressed: null,
});

function errorsFor(fields: Record<string, string[]>, prefix: string): string[] | undefined {
  const messages = Object.entries(fields)
    .filter(([key]) => key === prefix || key.startsWith(`${prefix}.`))
    .flatMap(([, value]) => value);
  return messages.length > 0 ? messages : undefined;
}

function ComposeForm(props: {
  options: ComposeEmailOptions;
  onDirtyChange: (dirty: boolean) => void;
  onCancel: () => void;
  onSent: (result: SendEmailResult) => void;
}) {
  const t = useT(messages);
  const tc = useT(common);
  const ids = useId();
  const mergeFields = useMergeFieldOptions();
  const [to, setTo] = useState<Recipient[]>(() => (props.options.to ?? []).map(toRecipient));
  const [cc, setCc] = useState<Recipient[]>(() => (props.options.cc ?? []).map(toRecipient));
  const [showCc, setShowCc] = useState((props.options.cc ?? []).length > 0);
  const [subject, setSubject] = useState(props.options.subject ?? "");
  const [bodyHtml, setBodyHtml] = useState(props.options.bodyHtml ?? "");
  const [templateId, setTemplateId] = useState<string | null>(null);
  const [accountId, setAccountId] = useState<string>("default");
  const [tab, setTab] = useState("write");
  const [fields, setFields] = useState<Record<string, string[]>>({});
  const [pendingTemplate, setPendingTemplate] = useState<string | null>(null);
  const [preview, setPreview] = useState<EmailPreview | null>(null);
  const senders = useSenderAccounts();
  const templates = useTemplates({ pageSize: 200 });
  const previewMutation = usePreview();
  const send = useSendEmail();

  // Suppression of the recipients the dialog started with.
  const initialIds = useMemo(
    () =>
      [...(props.options.to ?? []), ...(props.options.cc ?? [])]
        .map((recipient) => recipient.contactId)
        .filter((id): id is string => Boolean(id))
        .join(","),
    [props.options],
  );
  const initial = useRecipientSuggestions({ ids: initialIds || undefined });
  useEffect(() => {
    const items = initial.data?.items;
    if (!items) return;
    const byContact = new Map(items.map((item) => [item.contactId, item.suppressed]));
    const update = (list: Recipient[]) =>
      list.map((recipient) =>
        recipient.contactId && byContact.has(recipient.contactId)
          ? { ...recipient, suppressed: byContact.get(recipient.contactId) ?? null }
          : recipient,
      );
    setTo(update);
    setCc(update);
  }, [initial.data]);

  const dirty = subject !== (props.options.subject ?? "") || bodyHtml !== (props.options.bodyHtml ?? "");
  useUnsavedChanges(dirty);
  const { onDirtyChange } = props;
  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange]);

  const all = [...to, ...cc];
  const suppressed = all.filter((recipient) => recipient.suppressed);
  const single = all.length === 1 ? all[0]! : null;

  const applyTemplate = (id: string) => {
    const template = templates.data?.items.find((item) => item.id === id);
    if (!template) return;
    setTemplateId(id);
    setSubject(template.subject);
    setBodyHtml(template.bodyHtml);
  };
  const chooseTemplate = (id: string) => {
    if (id === "none") {
      setTemplateId(null);
      return;
    }
    if (bodyHtml.trim() && bodyHtml !== props.options.bodyHtml) setPendingTemplate(id);
    else applyTemplate(id);
  };

  const loadPreview = async () => {
    try {
      setPreview(
        await previewMutation.mutateAsync({
          subject,
          bodyHtml,
          contactId: single?.contactId ?? null,
          includeSignature: true,
        }),
      );
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };

  const submit = async () => {
    setFields({});
    const payload = (list: Recipient[]) =>
      list.map((recipient) =>
        recipient.contactId
          ? { contactId: recipient.contactId }
          : { email: recipient.email, name: recipient.name },
      );
    try {
      const result = await send.mutateAsync({
        to: payload(to),
        cc: cc.length > 0 ? payload(cc) : undefined,
        subject,
        bodyHtml,
        templateId,
        accountId: accountId === "default" ? null : accountId,
        inReplyToEmailId: props.options.inReplyToEmailId ?? null,
      });
      const optedOut = result.recipients.filter((recipient) => recipient.suppressed).length;
      toast.success(optedOut > 0 ? t("queuedSuppressed", { count: optedOut }) : t("queued"));
      props.onSent(result);
    } catch (error) {
      if (error instanceof ApiError && error.fields) setFields(error.fields);
      setTab("write");
      toast.error(errorMessage(error));
    }
  };

  const senderItems = senders.data ?? [];
  const templateItems = templates.data?.items ?? [];

  return (
    // Only the Send button sends: Enter in a field must not, as an email can't be taken back.
    <form onSubmit={(event) => event.preventDefault()} className="grid min-w-0 gap-4" noValidate>
      <DialogHeader>
        <DialogTitle>{t("composeTitle")}</DialogTitle>
        <DialogDescription>{t("composeDescription")}</DialogDescription>
      </DialogHeader>

      <Field data-invalid={errorsFor(fields, "to") ? true : undefined}>
        <div className="flex items-center justify-between gap-2">
          <FieldLabel htmlFor={`${ids}-to`}>{t("recipientsTo")}</FieldLabel>
          {!showCc ? (
            <Button
              type="button"
              variant="link"
              size="sm"
              className="h-auto p-0"
              onClick={() => setShowCc(true)}
            >
              {t("addCc")}
            </Button>
          ) : null}
        </div>
        <RecipientInput
          id={`${ids}-to`}
          value={to}
          onChange={setTo}
          invalid={Boolean(errorsFor(fields, "to"))}
          describedBy={`${ids}-to-hint`}
          autoFocus={to.length === 0}
        />
        <FieldDescription id={`${ids}-to-hint`}>{t("recipientHint")}</FieldDescription>
        <FieldError errors={errorsFor(fields, "to")?.map((message) => ({ message }))} />
      </Field>
      {showCc ? (
        <Field data-invalid={errorsFor(fields, "cc") ? true : undefined}>
          <FieldLabel htmlFor={`${ids}-cc`}>{t("recipientsCc")}</FieldLabel>
          <RecipientInput
            id={`${ids}-cc`}
            value={cc}
            onChange={setCc}
            invalid={Boolean(errorsFor(fields, "cc"))}
          />
          <FieldError errors={errorsFor(fields, "cc")?.map((message) => ({ message }))} />
        </Field>
      ) : null}

      {suppressed.length > 0 ? (
        <Alert>
          <TriangleAlert />
          <AlertTitle>{t("suppressedTitle")}</AlertTitle>
          <AlertDescription>
            <p>{t("suppressedText")}</p>
            <ul className="list-disc pl-5">
              {suppressed.map((recipient) => (
                <li key={recipient.key}>
                  {recipient.name || recipient.email}: {t(`reason_${recipient.suppressed!}`)}
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2">
        {senderItems.length > 1 ? (
          <Field data-invalid={fields.accountId ? true : undefined}>
            <FieldLabel htmlFor={`${ids}-sender`}>{t("sender")}</FieldLabel>
            <Select value={accountId} onValueChange={setAccountId}>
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
            <FieldError errors={fields.accountId?.map((message) => ({ message }))} />
          </Field>
        ) : null}
        {templateItems.length > 0 ? (
          <Field>
            <FieldLabel htmlFor={`${ids}-template`}>{t("template")}</FieldLabel>
            <Select value={templateId ?? "none"} onValueChange={chooseTemplate}>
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
      </div>

      <Field data-invalid={fields.subject ? true : undefined}>
        <FieldLabel htmlFor={`${ids}-subject`}>{t("subject")}</FieldLabel>
        <Input
          id={`${ids}-subject`}
          value={subject}
          onChange={(event) => setSubject(event.target.value)}
          maxLength={500}
          required
          aria-invalid={fields.subject ? true : undefined}
          autoFocus={to.length > 0}
        />
        <FieldError errors={fields.subject?.map((message) => ({ message }))} />
      </Field>

      <Tabs
        value={tab}
        onValueChange={(value) => {
          setTab(value);
          if (value === "preview") void loadPreview();
        }}
        className="min-w-0"
      >
        <TabsList>
          <TabsTrigger value="write">{t("write_tab")}</TabsTrigger>
          <TabsTrigger value="preview">{t("preview_tab")}</TabsTrigger>
        </TabsList>
        <TabsContent value="write" className="grid gap-2">
          <Field data-invalid={fields.bodyHtml ? true : undefined}>
            <FieldLabel id={`${ids}-body-label`} className="sr-only">
              {t("body")}
            </FieldLabel>
            <RichTextEditor
              value={bodyHtml}
              onChange={setBodyHtml}
              mergeFields={mergeFields}
              placeholder={t("bodyPlaceholder")}
              aria-labelledby={`${ids}-body-label`}
              aria-describedby={`${ids}-body-hint`}
              invalid={Boolean(fields.bodyHtml)}
            />
            <FieldDescription id={`${ids}-body-hint`}>
              {t("personalFieldsHint")} {t("signatureHint")}
            </FieldDescription>
            <FieldError errors={fields.bodyHtml?.map((message) => ({ message }))} />
          </Field>
        </TabsContent>
        <TabsContent value="preview" className="grid gap-3">
          {previewMutation.isPending || !preview ? (
            <LoadingState />
          ) : (
            <>
              <p className="text-muted-foreground text-sm">
                {single?.contactId
                  ? t("previewFor", { name: single.name ?? single.email })
                  : t("previewSample")}
              </p>
              {preview.unknownFields.length > 0 ? (
                <Alert variant="destructive">
                  <TriangleAlert />
                  <AlertDescription>
                    {t("unknownFields", {
                      fields: preview.unknownFields.map((key) => `{{${key}}}`).join(", "),
                    })}
                  </AlertDescription>
                </Alert>
              ) : null}
              <p className="font-medium break-words">{preview.subject || t("noSubject")}</p>
              <EmailFrame html={preview.html} title={t("emailFrame")} />
            </>
          )}
        </TabsContent>
      </Tabs>

      <DialogFooter className="gap-2">
        <Button type="button" variant="outline" onClick={props.onCancel}>
          {tc("cancel")}
        </Button>
        <Button type="button" disabled={send.isPending || to.length === 0} onClick={() => void submit()}>
          {send.isPending ? <Spinner /> : <Send />}
          {send.isPending ? t("sending") : t("send")}
        </Button>
      </DialogFooter>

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
    </form>
  );
}

/**
 * Writes one email to contacts or addresses: recipients with suppression
 * warnings, sender account, template, rich-text body with merge fields and a
 * preview. Sending queues the message; it appears in the email log and on
 * the contacts' timelines once sent.
 */
export function ComposeEmailDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  options?: ComposeEmailOptions;
  onSent?: (result: SendEmailResult) => void;
}) {
  const t = useT(messages);
  const [dirty, setDirty] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const { onOpenChange } = props;
  const requestClose = useCallback(() => {
    if (dirty) setConfirmDiscard(true);
    else onOpenChange(false);
  }, [dirty, onOpenChange]);

  return (
    <>
      <Dialog open={props.open} onOpenChange={(open) => (open ? onOpenChange(true) : requestClose())}>
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-3xl">
          {props.open ? (
            <ComposeForm
              options={props.options ?? {}}
              onDirtyChange={setDirty}
              onCancel={requestClose}
              onSent={(result) => {
                setDirty(false);
                onOpenChange(false);
                props.onSent?.(result);
              }}
            />
          ) : null}
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={confirmDiscard}
        onOpenChange={setConfirmDiscard}
        title={t("discardTitle")}
        description={t("discardText")}
        destructive
        onConfirm={() => {
          setDirty(false);
          onOpenChange(false);
        }}
      />
    </>
  );
}

/**
 * Opens the compose dialog from anywhere:
 *
 *   const compose = useComposeEmail();
 *   <Button onClick={() => compose.open({ to: [{ contactId, email, name }] })}>Send email</Button>
 *   {compose.dialog}
 */
export function useComposeEmail(defaults: { onSent?: (result: SendEmailResult) => void } = {}): {
  open: (options?: ComposeEmailOptions) => void;
  dialog: ReactNode;
} {
  const [state, setState] = useState<{ open: boolean; options: ComposeEmailOptions; key: number }>({
    open: false,
    options: {},
    key: 0,
  });
  const open = useCallback(
    (options: ComposeEmailOptions = {}) =>
      setState((current) => ({ open: true, options, key: current.key + 1 })),
    [],
  );
  const dialog = (
    <ComposeEmailDialog
      key={state.key}
      open={state.open}
      onOpenChange={(value) => setState((current) => ({ ...current, open: value }))}
      options={state.options}
      onSent={defaults.onSent}
    />
  );
  return { open, dialog };
}
