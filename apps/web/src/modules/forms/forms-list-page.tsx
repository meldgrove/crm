import { useState } from "react";
import { createRoute, Link, useNavigate } from "@tanstack/react-router";
import {
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Copy,
  ExternalLink,
  MoreHorizontal,
  Plus,
  Trash2,
  Users,
} from "lucide-react";
import { toast } from "sonner";
import { z } from "zod";
import { FORM_STATUSES, type FormStatus, type FormSummary } from "@crm/shared/api/forms";
import { levelAtLeast } from "@crm/shared/roles";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Page, PageHeader } from "@/components/layout/page";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { ConfirmDialog } from "@/components/records/confirm-dialog";
import { ShareDialog } from "@/components/records/share-dialog";
import { useDebounced } from "@/components/records/hooks";
import { useFormatter, useHasRole } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { errorMessage } from "@/lib/api";
import { appRoute } from "@/routes/app";
import { useDeleteForm, useFormAction, useForms } from "./api";
import { messages } from "./messages";
import { FormStatusBadge } from "./components/labels";

const ALL = "all";

function RowActions({ form }: { form: FormSummary }) {
  const t = useT(messages);
  const tc = useT(common);
  const navigate = useNavigate();
  const isMember = useHasRole("member");
  const action = useFormAction();
  const remove = useDeleteForm();
  const [sharing, setSharing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const canManage = isMember && levelAtLeast(form.access, "manage");

  const duplicate = async () => {
    try {
      const copy = await action.mutateAsync({ id: form.id, action: "duplicate" });
      toast.success(t("duplicated"));
      await navigate({ to: "/forms/$id", params: { id: copy.id } });
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };
  const destroy = async () => {
    try {
      await remove.mutateAsync(form.id);
      toast.success(t("deleted"));
    } catch (error) {
      toast.error(errorMessage(error));
      throw error;
    }
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-sm" aria-label={t("formActions", { title: form.title })}>
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {form.status !== "draft" ? (
            <DropdownMenuItem asChild>
              <a href={form.publicUrl} target="_blank" rel="noreferrer">
                <ExternalLink />
                {t("openPage")}
              </a>
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem onSelect={() => setSharing(true)}>
            <Users />
            {tc("share")}
          </DropdownMenuItem>
          {isMember ? (
            <DropdownMenuItem onSelect={() => void duplicate()}>
              <Copy />
              {t("duplicate")}
            </DropdownMenuItem>
          ) : null}
          {canManage ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onSelect={() => setDeleting(true)}>
                <Trash2 />
                {t("delete")}
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      <ShareDialog
        entityType="form"
        ids={[form.id]}
        name={form.title}
        open={sharing}
        onOpenChange={setSharing}
      />
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={t("deleteTitle", { title: form.title })}
        description={t("deleteText")}
        confirmLabel={t("delete")}
        destructive
        onConfirm={destroy}
      />
    </>
  );
}

function FormsListPage() {
  const t = useT(messages);
  const tc = useT(common);
  const format = useFormatter();
  const isMember = useHasRole("member");
  const search = formsRoute.useSearch();
  const navigate = formsRoute.useNavigate();
  const [query, setQuery] = useState(search.q ?? "");
  const q = useDebounced(query.trim(), 300);
  const page = search.page ?? 1;
  const forms = useForms({ q: q || undefined, status: search.status, page });
  const pages = forms.data ? Math.max(1, Math.ceil(forms.data.total / forms.data.pageSize)) : 1;
  const setSearch = (next: Partial<typeof search>) =>
    void navigate({ search: (previous: typeof search) => ({ ...previous, ...next }), replace: true });

  const newButton = isMember ? (
    <Button asChild>
      <Link to="/forms/new">
        <Plus />
        {t("newForm")}
      </Link>
    </Button>
  ) : null;

  return (
    <Page>
      <PageHeader title={t("title")} description={t("description")} actions={newButton} />
      <div className="flex flex-col gap-2 sm:flex-row">
        <Input
          type="search"
          value={query}
          placeholder={t("searchForms")}
          aria-label={t("searchForms")}
          className="sm:max-w-xs"
          onChange={(event) => {
            setQuery(event.target.value);
            setSearch({ q: event.target.value.trim() || undefined, page: undefined });
          }}
        />
        <Select
          value={search.status ?? ALL}
          onValueChange={(value) =>
            setSearch({ status: value === ALL ? undefined : (value as FormStatus), page: undefined })
          }
        >
          <SelectTrigger className="w-full sm:w-44" aria-label={t("status")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>{t("allStatuses")}</SelectItem>
            {FORM_STATUSES.map((status) => (
              <SelectItem key={status} value={status}>
                {t(`status_${status}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {forms.isPending ? (
        <LoadingState />
      ) : forms.isError ? (
        <ErrorState error={forms.error} onRetry={() => void forms.refetch()} />
      ) : forms.data.items.length === 0 ? (
        q || search.status ? (
          <p className="text-muted-foreground py-8 text-center text-sm">{t("noMatches")}</p>
        ) : (
          <EmptyState
            icon={<ClipboardList />}
            title={t("emptyTitle")}
            description={t("emptyText")}
            action={newButton}
          />
        )
      ) : (
        <>
          <div className="rounded-md border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("form")}</TableHead>
                  <TableHead>{t("status")}</TableHead>
                  <TableHead className="text-right">{t("submissions")}</TableHead>
                  <TableHead className="hidden md:table-cell">{t("lastSubmission")}</TableHead>
                  <TableHead className="hidden lg:table-cell">{tc("owner")}</TableHead>
                  <TableHead className="text-right">
                    <span className="sr-only">{tc("actions")}</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {forms.data.items.map((form) => (
                  <TableRow key={form.id}>
                    <TableCell className="max-w-72 align-top whitespace-normal">
                      <Link
                        to="/forms/$id"
                        params={{ id: form.id }}
                        className="font-medium break-words underline-offset-4 hover:underline"
                      >
                        {form.title}
                      </Link>
                      <div className="text-muted-foreground truncate font-mono text-xs">{form.slug}</div>
                    </TableCell>
                    <TableCell className="align-top">
                      <FormStatusBadge status={form.status} />
                    </TableCell>
                    <TableCell className="text-right align-top">
                      <Link
                        to="/forms/$id"
                        params={{ id: form.id }}
                        search={{ tab: "submissions" }}
                        className="underline-offset-4 hover:underline"
                        aria-label={`${t("submissions")}: ${format.number(form.submissionCount)}`}
                      >
                        {format.number(form.submissionCount)}
                      </Link>
                    </TableCell>
                    <TableCell className="text-muted-foreground hidden align-top md:table-cell">
                      {form.lastSubmissionAt ? (
                        <time dateTime={form.lastSubmissionAt} title={format.dateTime(form.lastSubmissionAt)}>
                          {format.relative(form.lastSubmissionAt)}
                        </time>
                      ) : (
                        t("never")
                      )}
                    </TableCell>
                    <TableCell className="text-muted-foreground hidden align-top lg:table-cell">
                      {form.owner?.label ?? "–"}
                    </TableCell>
                    <TableCell className="text-right align-top">
                      <RowActions form={form} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          {pages > 1 ? (
            <nav className="flex items-center justify-between gap-2" aria-label={t("title")}>
              <Button
                variant="outline"
                size="sm"
                disabled={page <= 1}
                onClick={() => setSearch({ page: page - 1 > 1 ? page - 1 : undefined })}
              >
                <ChevronLeft />
                {t("previous")}
              </Button>
              <span className="text-muted-foreground text-sm">{t("pageOf", { page, pages })}</span>
              <Button
                variant="outline"
                size="sm"
                disabled={page >= pages}
                onClick={() => setSearch({ page: page + 1 })}
              >
                {t("next")}
                <ChevronRight />
              </Button>
            </nav>
          ) : null}
        </>
      )}
    </Page>
  );
}

export const formsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/forms",
  validateSearch: z.object({
    q: z.string().max(200).optional().catch(undefined),
    status: z.enum(FORM_STATUSES).optional().catch(undefined),
    page: z.coerce.number().int().min(1).optional().catch(undefined),
  }),
  component: FormsListPage,
});
