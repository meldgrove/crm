import { useEffect, useId, useState, type FormEvent } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import {
  ArrowLeft,
  Braces,
  FileText,
  MoreHorizontal,
  PenLine,
  Plus,
  Search,
  TriangleAlert,
} from "lucide-react";
import type { EmailPreview, EmailTemplate } from "@crm/shared/api/email-templates";
import { Page, PageHeader } from "@meldgrove/ui/page";
import { EmptyState, ErrorState, LoadingState } from "@meldgrove/ui/states";
import { DraftConflict, DraftDialog, useDraft } from "@/components/draft";
import { RichTextEditor } from "@/components/rich-text-editor";
import { ConfirmDialog } from "@meldgrove/ui/confirm-dialog";
import { Alert, AlertDescription } from "@meldgrove/ui/alert";
import { Badge } from "@meldgrove/ui/badge";
import { Button } from "@meldgrove/ui/button";
import {
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@meldgrove/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@meldgrove/ui/dropdown-menu";
import { Field, FieldDescription, FieldError, FieldLabel } from "@meldgrove/ui/field";
import { Input } from "@meldgrove/ui/input";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@meldgrove/ui/input-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@meldgrove/ui/select";
import { Spinner } from "@meldgrove/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@meldgrove/ui/tabs";
import { useFormatter, useHasRole, useMe } from "@/hooks/use-me";
import { errorMessage } from "@/lib/api";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { useDeleteTemplate, usePreview, useSaveTemplate, useTemplateCategories, useTemplates } from "../api";
import { messages } from "../messages";
import { EmailFrame } from "../components/email-frame";
import { RecipientInput, type Recipient } from "../components/recipient-input";
import { useUrlSearchText } from "../components/url-search";
import { useComposeEmail } from "../compose";
import { useMergeFieldOptions } from "../merge-field-options";

export type TemplatesSearch = { q?: string; category?: string; page?: number };

const PAGE_SIZE = 50;

const templateValues = (template?: EmailTemplate) => ({
  name: template?.name ?? "",
  category: template?.category ?? "",
  teamId: template?.team?.id ?? "none",
  subject: template?.subject ?? "",
  bodyHtml: template?.bodyHtml ?? "",
});

function TemplateForm(props: { template: EmailTemplate | null; onDone: () => void }) {
  const t = useT(messages);
  const tc = useT(common);
  const ids = useId();
  const me = useMe();
  const mergeFields = useMergeFieldOptions();
  const categories = useTemplateCategories();
  const save = useSaveTemplate();
  const previewMutation = usePreview();
  const editing = props.template;
  const {
    values,
    set,
    setValues,
    errors: fields,
    conflict,
    reload,
    save: saveDraft,
  } = useDraft(editing ?? undefined, templateValues);
  const { name, category, teamId, subject, bodyHtml } = values;
  const [tab, setTab] = useState("write");
  const [previewFor, setPreviewFor] = useState<Recipient[]>([]);
  const [preview, setPreview] = useState<EmailPreview | null>(null);
  const contactId = previewFor.find((recipient) => recipient.contactId)?.contactId ?? null;

  const loadPreview = async () => {
    try {
      setPreview(await previewMutation.mutateAsync({ subject, bodyHtml, contactId }));
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };
  useEffect(() => {
    if (tab === "preview") void loadPreview();
    // Refresh when the chosen contact changes while the preview is open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contactId]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (conflict) return;
    try {
      await saveDraft(() =>
        save.mutateAsync({
          id: editing?.id,
          name: name.trim(),
          subject,
          bodyHtml,
          category: category.trim() || null,
          teamId: teamId === "none" ? null : teamId,
        }),
      );
      toast.success(t("templateSaved"));
      props.onDone();
    } catch (error) {
      setTab("write");
      toast.error(errorMessage(error));
    }
  };

  return (
    <form onSubmit={(event) => void submit(event)} className="grid min-w-0 gap-4" noValidate>
      <DialogHeader>
        <DialogTitle>{editing ? t("editTemplate") : t("newTemplate")}</DialogTitle>
        <DialogDescription>{t("templatesDescription")}</DialogDescription>
      </DialogHeader>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field data-invalid={fields.name ? true : undefined}>
          <FieldLabel htmlFor={`${ids}-name`}>{t("templateName")}</FieldLabel>
          <Input
            id={`${ids}-name`}
            value={name}
            onChange={(event) => set("name", event.target.value)}
            maxLength={200}
            required
            autoFocus
            aria-invalid={fields.name ? true : undefined}
          />
          <FieldError errors={fields.name?.map((message) => ({ message }))} />
        </Field>
        <Field data-invalid={fields.category ? true : undefined}>
          <FieldLabel htmlFor={`${ids}-category`}>{t("category")}</FieldLabel>
          <Input
            id={`${ids}-category`}
            value={category}
            onChange={(event) => set("category", event.target.value)}
            maxLength={100}
            list={`${ids}-categories`}
            placeholder={t("categoryPlaceholder")}
          />
          <datalist id={`${ids}-categories`}>
            {(categories.data ?? []).map((item) => (
              <option key={item} value={item} />
            ))}
          </datalist>
          <FieldError errors={fields.category?.map((message) => ({ message }))} />
        </Field>
      </div>
      <Field data-invalid={fields.teamId ? true : undefined}>
        <FieldLabel htmlFor={`${ids}-team`}>{t("shareWithTeam")}</FieldLabel>
        <Select value={teamId} onValueChange={(value) => set("teamId", value)}>
          <SelectTrigger id={`${ids}-team`} className="w-full sm:w-72" aria-describedby={`${ids}-team-hint`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="none">{t("noTeam")}</SelectItem>
            {me.teams.map((team) => (
              <SelectItem key={team.id} value={team.id}>
                {team.name}
              </SelectItem>
            ))}
            {editing?.team && !me.teams.some((team) => team.id === editing.team!.id) ? (
              <SelectItem value={editing.team.id}>{editing.team.label}</SelectItem>
            ) : null}
          </SelectContent>
        </Select>
        <FieldDescription id={`${ids}-team-hint`}>{t("shareHint")}</FieldDescription>
        <FieldError errors={fields.teamId?.map((message) => ({ message }))} />
      </Field>
      <Field data-invalid={fields.subject ? true : undefined}>
        <FieldLabel htmlFor={`${ids}-subject`}>{t("subject")}</FieldLabel>
        <InputGroup>
          <InputGroupInput
            id={`${ids}-subject`}
            value={subject}
            onChange={(event) => set("subject", event.target.value)}
            maxLength={500}
            aria-invalid={fields.subject ? true : undefined}
          />
          <InputGroupAddon align="inline-end">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <InputGroupButton size="icon-xs" aria-label={t("insertField")} title={t("insertField")}>
                  <Braces />
                </InputGroupButton>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="max-h-72 overflow-y-auto">
                <DropdownMenuLabel>{t("insertField")}</DropdownMenuLabel>
                {mergeFields
                  .filter((field) => field.key !== "unsubscribe.url")
                  .map((field) => (
                    <DropdownMenuItem
                      key={field.key}
                      onSelect={() =>
                        setValues((current) => ({
                          ...current,
                          subject: `${current.subject}{{${field.key}}}`,
                        }))
                      }
                    >
                      {field.label}
                    </DropdownMenuItem>
                  ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </InputGroupAddon>
        </InputGroup>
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
        <TabsContent value="write">
          <Field data-invalid={fields.bodyHtml ? true : undefined}>
            <FieldLabel id={`${ids}-body`} className="sr-only">
              {t("body")}
            </FieldLabel>
            <RichTextEditor
              value={bodyHtml}
              onChange={(html) => set("bodyHtml", html)}
              mergeFields={mergeFields}
              placeholder={t("bodyPlaceholder")}
              aria-labelledby={`${ids}-body`}
              invalid={Boolean(fields.bodyHtml)}
            />
            <FieldError errors={fields.bodyHtml?.map((message) => ({ message }))} />
          </Field>
        </TabsContent>
        <TabsContent value="preview" className="grid gap-3">
          <Field>
            <FieldLabel htmlFor={`${ids}-preview-contact`}>{t("previewContact")}</FieldLabel>
            <RecipientInput
              id={`${ids}-preview-contact`}
              value={previewFor}
              onChange={(value) => setPreviewFor(value.slice(-1))}
            />
            <FieldDescription>{contactId ? null : t("previewSample")}</FieldDescription>
          </Field>
          {previewMutation.isPending || !preview ? (
            <LoadingState />
          ) : (
            <>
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
      {conflict ? <DraftConflict onReload={reload} /> : null}
      <DialogFooter className="gap-2">
        <DialogClose asChild>
          <Button type="button" variant="outline">
            {tc("cancel")}
          </Button>
        </DialogClose>
        <Button type="submit" disabled={save.isPending || conflict}>
          {save.isPending ? <Spinner /> : null}
          {save.isPending ? tc("saving") : tc("save")}
        </Button>
      </DialogFooter>
    </form>
  );
}

function TemplateRow(props: {
  template: EmailTemplate;
  onEdit: () => void;
  onDelete: () => void;
  onUse: (() => void) | null;
}) {
  const t = useT(messages);
  const tc = useT(common);
  const format = useFormatter();
  const { template } = props;
  const canManage = template.access === "manage";
  return (
    <li className="flex items-start gap-3 px-4 py-3">
      <span
        className="bg-muted text-muted-foreground mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full"
        aria-hidden
      >
        <FileText className="size-4" />
      </span>
      <div className="grid min-w-0 flex-1 gap-0.5">
        {canManage ? (
          <button
            type="button"
            onClick={props.onEdit}
            className="truncate text-left font-medium underline-offset-4 hover:underline"
          >
            {template.name}
          </button>
        ) : (
          <span className="truncate font-medium">{template.name}</span>
        )}
        <span className="text-muted-foreground truncate text-sm">{template.subject || t("noSubject")}</span>
        <span className="text-muted-foreground flex flex-wrap items-center gap-1 text-xs">
          {template.category ? <Badge variant="secondary">{template.category}</Badge> : null}
          {template.team ? <Badge variant="outline">{template.team.label}</Badge> : null}
          {template.owner ? (
            <span>
              {t("owner")}: {template.owner.label}
            </span>
          ) : null}
          <span aria-hidden>·</span>
          <time dateTime={template.updatedAt}>{format.date(template.updatedAt)}</time>
        </span>
      </div>
      {props.onUse || canManage ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label={tc("actions")}>
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {props.onUse ? (
              <DropdownMenuItem onSelect={props.onUse}>
                <PenLine />
                {t("write")}
              </DropdownMenuItem>
            ) : null}
            {canManage ? (
              <>
                <DropdownMenuItem onSelect={props.onEdit}>{tc("edit")}</DropdownMenuItem>
                <DropdownMenuItem variant="destructive" onSelect={props.onDelete}>
                  {tc("delete")}
                </DropdownMenuItem>
              </>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </li>
  );
}

/** /emails/templates: templates the person can use; members create, owners and managers edit. */
export function TemplatesPage({ search }: { search: TemplatesSearch }) {
  const t = useT(messages);
  const tc = useT(common);
  const navigate = useNavigate({ from: "/emails/templates" });
  const [query, setQuery] = useUrlSearchText(search.q, (q) => {
    void navigate({
      search: (previous: typeof search) => ({ ...previous, q, page: undefined }),
      replace: true,
    });
  });
  const canCreate = useHasRole("member");
  const compose = useComposeEmail({ available: canCreate });
  const page = search.page ?? 1;
  const templates = useTemplates({ q: search.q, category: search.category, page, pageSize: PAGE_SIZE });
  const categories = useTemplateCategories();
  const remove = useDeleteTemplate();
  const [editing, setEditing] = useState<EmailTemplate | "new" | null>(null);
  const [deleting, setDeleting] = useState<EmailTemplate | null>(null);

  // The dialog follows the list, so it notices when somebody else changes the template.
  const listed = templates.data?.items.find((item) => editing !== "new" && item.id === editing?.id);
  if (listed && listed !== editing) setEditing(listed);

  const pages = templates.data ? Math.max(1, Math.ceil(templates.data.total / PAGE_SIZE)) : 1;
  const newButton = canCreate ? (
    <Button onClick={() => setEditing("new")}>
      <Plus />
      {t("newTemplate")}
    </Button>
  ) : null;

  return (
    <Page>
      <div>
        <Button variant="ghost" size="sm" asChild className="-ml-2">
          <Link to="/emails">
            <ArrowLeft />
            {t("back")}
          </Link>
        </Button>
      </div>
      <PageHeader title={t("templatesTitle")} description={t("templatesDescription")} actions={newButton} />
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <InputGroup className="sm:max-w-sm">
          <InputGroupAddon>
            <Search />
          </InputGroupAddon>
          <InputGroupInput
            type="search"
            aria-label={tc("search")}
            placeholder={tc("searchPlaceholder")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </InputGroup>
        {(categories.data ?? []).length > 0 ? (
          <Select
            value={search.category ?? "all"}
            onValueChange={(value) =>
              void navigate({
                search: (previous: typeof search) => ({
                  ...previous,
                  category: value === "all" ? undefined : value,
                  page: undefined,
                }),
              })
            }
          >
            <SelectTrigger className="w-full sm:w-56" aria-label={t("category")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t("allCategories")}</SelectItem>
              {(categories.data ?? []).map((item) => (
                <SelectItem key={item} value={item}>
                  {item}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null}
      </div>
      {templates.isPending ? (
        <LoadingState />
      ) : templates.isError ? (
        <ErrorState error={templates.error} onRetry={() => void templates.refetch()} />
      ) : templates.data.items.length === 0 ? (
        <EmptyState
          icon={<FileText />}
          title={search.q || search.category ? tc("noResults") : t("templatesEmptyTitle")}
          description={t("templatesEmptyText")}
          action={search.q || search.category ? null : newButton}
        />
      ) : (
        <>
          <ul className="divide-y rounded-md border">
            {templates.data.items.map((template) => (
              <TemplateRow
                key={template.id}
                template={template}
                onEdit={() => setEditing(template)}
                onDelete={() => setDeleting(template)}
                onUse={
                  canCreate
                    ? () => compose.open({ subject: template.subject, bodyHtml: template.bodyHtml })
                    : null
                }
              />
            ))}
          </ul>
          {pages > 1 ? (
            <nav className="flex items-center justify-between gap-2" aria-label={tc("page", { page, pages })}>
              <Button
                variant="outline"
                size="sm"
                disabled={page <= 1}
                onClick={() =>
                  void navigate({
                    search: (previous: typeof search) => ({
                      ...previous,
                      page: page - 1 > 1 ? page - 1 : undefined,
                    }),
                  })
                }
              >
                {tc("back")}
              </Button>
              <span className="text-muted-foreground text-sm">{tc("page", { page, pages })}</span>
              <Button
                variant="outline"
                size="sm"
                disabled={page >= pages}
                onClick={() =>
                  void navigate({ search: (previous: typeof search) => ({ ...previous, page: page + 1 }) })
                }
              >
                {tc("next")}
              </Button>
            </nav>
          ) : null}
        </>
      )}
      <DraftDialog
        open={editing !== null}
        onClose={() => setEditing(null)}
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-3xl"
      >
        {editing !== null ? (
          <TemplateForm template={editing === "new" ? null : editing} onDone={() => setEditing(null)} />
        ) : null}
      </DraftDialog>
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={t("deleteTemplateTitle", { name: deleting?.name ?? "" })}
        description={t("deleteTemplateText")}
        confirmLabel={tc("delete")}
        destructive
        onConfirm={async () => {
          if (!deleting) return;
          try {
            await remove.mutateAsync(deleting.id);
            toast.success(t("templateDeleted"));
          } catch (error) {
            toast.error(errorMessage(error));
            throw error;
          }
        }}
      />
      {compose.dialog}
    </Page>
  );
}
