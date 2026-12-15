import { useState } from "react";
import { createRoute, Link, useNavigate } from "@tanstack/react-router";
import {
  ChevronLeft,
  Copy,
  ExternalLink,
  Lock,
  MoreHorizontal,
  RotateCcw,
  Send,
  Trash2,
  Users,
} from "lucide-react";
import { toast } from "sonner";
import { z } from "zod";
import type { Form } from "@crm/shared/api/forms";
import { levelAtLeast } from "@crm/shared/roles";
import { Button } from "@meldgrove/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@meldgrove/ui/dropdown-menu";
import { Spinner } from "@meldgrove/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@meldgrove/ui/tabs";
import { Page } from "@meldgrove/ui/page";
import { ErrorState, LoadingState } from "@meldgrove/ui/states";
import { ConfirmDialog } from "@meldgrove/ui/confirm-dialog";
import { ShareDialog } from "@/components/records/share-dialog";
import { useFormatter, useHasRole } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { errorMessage } from "@/lib/api";
import { loadFailed } from "@/lib/records";
import { appRoute } from "@/routes/app";
import { useDeleteForm, useForm, useFormAction } from "./api";
import { messages } from "./messages";
import { BuildTab } from "./components/build-tab";
import { FormStatusBadge } from "./components/labels";
import { SettingsTab } from "./components/settings-tab";
import { ShareTab } from "./components/share-tab";
import { SubmissionsTab } from "./components/submissions-tab";

const TABS = ["build", "settings", "submissions", "share"] as const;
type Tab = (typeof TABS)[number];

function FormHeader({ form, canWrite }: { form: Form; canWrite: boolean }) {
  const t = useT(messages);
  const navigate = useNavigate();
  const isMember = useHasRole("member");
  const action = useFormAction();
  const remove = useDeleteForm();
  const [sharing, setSharing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [closing, setClosing] = useState(false);
  const canManage = canWrite && levelAtLeast(form.access, "manage");

  const run = async (name: "publish" | "close" | "reopen") => {
    try {
      await action.mutateAsync({ id: form.id, action: name });
      toast.success(t(name === "publish" ? "published" : name === "close" ? "closed" : "reopened"));
    } catch (error) {
      toast.error(errorMessage(error));
      throw error;
    }
  };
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
    } catch (error) {
      toast.error(errorMessage(error));
      throw error;
    }
    toast.success(t("deleted"));
    await navigate({ to: "/forms", ignoreBlocker: true });
  };

  return (
    <div className="flex flex-col gap-3">
      <div>
        <Button variant="ghost" size="sm" asChild className="-ml-2">
          <Link to="/forms">
            <ChevronLeft />
            {t("allForms")}
          </Link>
        </Button>
      </div>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-semibold tracking-tight break-words">{form.title}</h1>
            <FormStatusBadge status={form.status} />
          </div>
          <p className="text-muted-foreground truncate font-mono text-xs">{form.publicUrl}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {form.status !== "draft" ? (
            <Button variant="outline" size="sm" asChild>
              <a href={form.publicUrl} target="_blank" rel="noreferrer">
                <ExternalLink />
                {t("openPage")}
              </a>
            </Button>
          ) : null}
          {canWrite && form.status === "draft" ? (
            <Button
              size="sm"
              disabled={action.isPending}
              onClick={() => void run("publish").catch(() => undefined)}
            >
              {action.isPending ? <Spinner /> : <Send />}
              {t("publish")}
            </Button>
          ) : null}
          {canWrite && form.status === "published" ? (
            <Button variant="outline" size="sm" onClick={() => setClosing(true)}>
              <Lock />
              {t("close")}
            </Button>
          ) : null}
          {canWrite && form.status === "closed" ? (
            <Button
              size="sm"
              disabled={action.isPending}
              onClick={() => void run("reopen").catch(() => undefined)}
            >
              {action.isPending ? <Spinner /> : <RotateCcw />}
              {t("reopen")}
            </Button>
          ) : null}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="icon-sm" aria-label={t("moreActions")}>
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => setSharing(true)}>
                <Users />
                {t("manageAccess")}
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
        </div>
      </div>
      <ShareDialog
        entityType="form"
        ids={[form.id]}
        name={form.title}
        open={sharing}
        onOpenChange={setSharing}
      />
      <ConfirmDialog
        open={closing}
        onOpenChange={setClosing}
        title={t("closeTitle")}
        description={t("closeText")}
        confirmLabel={t("close")}
        onConfirm={() => run("close")}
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
    </div>
  );
}

function FormPage() {
  const t = useT(messages);
  const format = useFormatter();
  const { id } = formRoute.useParams();
  const search = formRoute.useSearch();
  const navigate = formRoute.useNavigate();
  const isMember = useHasRole("member");
  const form = useForm(id);
  const tab: Tab = search.tab ?? "build";

  if (form.isPending) {
    return (
      <Page>
        <LoadingState />
      </Page>
    );
  }
  if (loadFailed(form)) {
    return (
      <Page>
        <ErrorState error={form.error} onRetry={() => void form.refetch()} />
      </Page>
    );
  }
  const data = form.data;
  const canWrite = isMember && levelAtLeast(data.access, "write");
  const setSearch = (next: Partial<typeof search>) =>
    void navigate({ search: (previous: typeof search) => ({ ...previous, ...next }), replace: true });

  return (
    <Page>
      <FormHeader form={data} canWrite={canWrite} />
      <Tabs
        value={tab}
        onValueChange={(next) =>
          setSearch({ tab: next === "build" ? undefined : (next as Tab), submission: undefined })
        }
      >
        <div className="max-w-full overflow-x-auto">
          <TabsList>
            <TabsTrigger value="build">{t("tab_build")}</TabsTrigger>
            <TabsTrigger value="settings">{t("tab_settings")}</TabsTrigger>
            <TabsTrigger value="submissions">
              {t("tab_submissions")}
              <span className="text-muted-foreground ml-1 tabular-nums">
                {format.number(data.submissionCount)}
              </span>
            </TabsTrigger>
            <TabsTrigger value="share">{t("tab_share")}</TabsTrigger>
          </TabsList>
        </div>
        {/* Build and Settings stay mounted, so unsaved edits survive switching tabs; not to another form. */}
        <TabsContent value="build" forceMount hidden={tab !== "build"} className="mt-4">
          <BuildTab key={data.id} form={data} canWrite={canWrite} />
        </TabsContent>
        <TabsContent value="settings" forceMount hidden={tab !== "settings"} className="mt-4">
          <SettingsTab key={data.id} form={data} canWrite={canWrite} />
        </TabsContent>
        <TabsContent value="submissions" className="mt-4">
          <SubmissionsTab
            form={data}
            selected={search.submission}
            onSelect={(submission) => setSearch({ submission })}
          />
        </TabsContent>
        <TabsContent value="share" className="mt-4">
          <ShareTab form={data} />
        </TabsContent>
      </Tabs>
    </Page>
  );
}

export const formRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/forms/$id",
  validateSearch: z.object({
    tab: z.enum(TABS).optional().catch(undefined),
    /** The submission shown in the side sheet. */
    submission: z.uuid().optional().catch(undefined),
  }),
  component: FormPage,
});
