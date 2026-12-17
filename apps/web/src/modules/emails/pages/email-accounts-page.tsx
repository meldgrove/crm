import { useEffect, useId, useState, type FormEvent } from "react";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { CircleAlert, Mail, MoreHorizontal, Plus, Search, ShieldOff } from "lucide-react";
import type { EmailAccount, InboundSecret } from "@crm/shared/api/email-accounts";
import { SUPPRESSION_REASONS, type Suppression, type SuppressionReason } from "@crm/shared/api/email";
import { Page, PageHeader } from "@meldgrove/ui/page";
import { EmptyState, ErrorState, LoadingState } from "@meldgrove/ui/states";
import { DraftDialog } from "@/components/draft";
import { ConfirmDialog } from "@meldgrove/ui/confirm-dialog";
import { Badge } from "@meldgrove/ui/badge";
import { Button } from "@meldgrove/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@meldgrove/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@meldgrove/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@meldgrove/ui/dropdown-menu";
import { Field, FieldError, FieldLabel } from "@meldgrove/ui/field";
import { Input } from "@meldgrove/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@meldgrove/ui/input-group";
import { Label } from "@meldgrove/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@meldgrove/ui/select";
import { Spinner } from "@meldgrove/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@meldgrove/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@meldgrove/ui/tabs";
import { useFormatter, useMe } from "@/hooks/use-me";
import { ApiError, errorMessage } from "@/lib/api";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { CopyButton, SecretReveal } from "@/modules/api-keys/components/secret-reveal";
import {
  useAddSuppression,
  useDeleteEmailAccount,
  useEmailAccounts,
  useRemoveSuppression,
  useRotateInboundSecret,
  useSuppressions,
  useTestEmailAccount,
} from "../api";
import { messages } from "../messages";
import { SuppressionBadge } from "../components/labels";
import { useUrlSearchText } from "../components/url-search";
import { AccountForm } from "./account-form";
import { SystemEmailCard } from "./system-email-card";

export type EmailAccountsSearch = {
  tab?: "accounts" | "suppressions";
  q?: string;
  reason?: SuppressionReason;
  page?: number;
};

function UrlLine({ label, value }: { label: string; value: string }) {
  const id = useId();
  return (
    <div className="grid gap-1">
      <Label htmlFor={id} className="text-xs">
        {label}
      </Label>
      <InputGroup>
        <InputGroupInput
          id={id}
          readOnly
          value={value}
          className="font-mono text-xs"
          onFocus={(event) => event.currentTarget.select()}
        />
        <InputGroupAddon align="inline-end">
          <CopyButton value={value} />
        </InputGroupAddon>
      </InputGroup>
    </div>
  );
}

function SecretDialog({ secret, onClose }: { secret: InboundSecret | null; onClose: () => void }) {
  const t = useT(messages);
  const tc = useT(common);
  // The secret stays hidden: the example names it by a variable.
  const example = secret
    ? `curl -X POST ${secret.inboundUrl} \\\n  -H "Authorization: Bearer $CRM_INBOUND_SECRET" \\\n  -H "Content-Type: message/rfc822" \\\n  --data-binary @message.eml`
    : "";
  return (
    <Dialog open={secret !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t("secretTitle")}</DialogTitle>
          <DialogDescription>{t("webhookSectionHint")}</DialogDescription>
        </DialogHeader>
        {secret ? (
          <div className="grid min-w-0 gap-4">
            <SecretReveal label={t("secretLabel")} value={secret.secret} warning={t("secretWarning")} />
            <UrlLine label={t("inboundUrl")} value={secret.inboundUrl} />
            <UrlLine label={t("eventsUrl")} value={secret.eventsUrl} />
            <div className="grid gap-1">
              <span className="text-xs font-medium">{t("curlExample")}</span>
              <pre className="bg-muted overflow-x-auto rounded-md p-3 text-xs">{example}</pre>
            </div>
          </div>
        ) : null}
        <DialogFooter>
          <Button onClick={onClose}>{tc("close")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function AccountCard(props: {
  account: EmailAccount;
  onEdit: () => void;
  onDelete: () => void;
  onSecret: () => void;
}) {
  const t = useT(messages);
  const tc = useT(common);
  const format = useFormatter();
  const test = useTestEmailAccount();
  const me = useMe();
  const { account } = props;
  const runTest = async (kind: "smtp" | "imap") => {
    try {
      const result = await test.mutateAsync({ id: account.id, kind });
      // Success in the person's language; a failure shows the mail server's own answer.
      const success =
        kind === "smtp"
          ? t("testSmtpOk", { email: me.user.email })
          : t("testImapOk", { count: format.number(result.messageCount ?? 0) });
      if (result.ok) toast.success(t("testOk"), { description: success });
      else toast.error(t("testFailed"), { description: result.message });
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };
  const when = (value: string | null) => (value ? format.relative(value) : t("never"));

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          <span className="break-words">{account.name}</span>
          {account.isDefault ? <Badge>{t("defaultBadge")}</Badge> : null}
          {!account.isActive ? <Badge variant="outline">{t("inactiveBadge")}</Badge> : null}
          {account.imapEnabled ? <Badge variant="secondary">{t("imapBadge")}</Badge> : null}
          {account.hasInboundSecret ? <Badge variant="secondary">{t("webhookBadge")}</Badge> : null}
        </CardTitle>
        <CardDescription className="break-words">
          {account.fromName} &lt;{account.fromEmail}&gt; ·{" "}
          {account.team ? account.team.label : t("organizationWide")}
        </CardDescription>
        <CardAction>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label={tc("actions")} disabled={test.isPending}>
                {test.isPending ? <Spinner /> : <MoreHorizontal />}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={props.onEdit}>{tc("edit")}</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void runTest("smtp")}>{t("testSmtp")}</DropdownMenuItem>
              {account.imapEnabled ? (
                <DropdownMenuItem onSelect={() => void runTest("imap")}>{t("testImap")}</DropdownMenuItem>
              ) : null}
              <DropdownMenuItem onSelect={props.onSecret}>
                {account.hasInboundSecret ? t("regenerateSecret") : t("generateSecret")}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onSelect={props.onDelete}>
                {tc("delete")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </CardAction>
      </CardHeader>
      <CardContent className="text-muted-foreground grid gap-1 text-sm">
        <p className="break-words">
          SMTP: {account.smtpHost}:{account.smtpPort} ({t(`security_${account.smtpSecurity}`)}) ·{" "}
          {t("sendRate")}: {format.number(account.sendRatePerMinute)}
        </p>
        {account.imapEnabled ? (
          <p className="break-words">
            IMAP: {account.imapHost}:{account.imapPort} · {account.imapMailbox} ·{" "}
            {t("lastPolled", { date: when(account.imapLastPolledAt) })}
          </p>
        ) : null}
        {account.imapEnabled || account.hasInboundSecret ? (
          <p>{t("lastInbound", { date: when(account.lastInboundAt) })}</p>
        ) : null}
        {account.lastTestedAt ? <p>{t("lastTested", { date: when(account.lastTestedAt) })}</p> : null}
        {account.lastTestError ? (
          <p className="text-destructive flex items-start gap-1 break-words">
            <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
            {t("testError", { message: account.lastTestError })}
          </p>
        ) : null}
        {account.lastInboundError ? (
          <p className="text-destructive flex items-start gap-1 break-words">
            <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
            {t("inboundError", { message: account.lastInboundError })}
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}

function AccountsTab() {
  const t = useT(messages);
  const tc = useT(common);
  const accounts = useEmailAccounts();
  const remove = useDeleteEmailAccount();
  const rotate = useRotateInboundSecret();
  const [editing, setEditing] = useState<EmailAccount | "new" | null>(null);
  const [deleting, setDeleting] = useState<EmailAccount | null>(null);
  const [rotating, setRotating] = useState<EmailAccount | null>(null);
  const [secret, setSecret] = useState<InboundSecret | null>(null);

  // The dialog follows the list, so it notices when somebody else changes the account.
  const listed = accounts.data?.find((item) => editing !== "new" && item.id === editing?.id);
  if (listed && listed !== editing) setEditing(listed);

  const createSecret = async (account: EmailAccount) => {
    try {
      setSecret(await rotate.mutateAsync(account.id));
    } catch (error) {
      toast.error(errorMessage(error));
      throw error;
    }
  };
  const addButton = (
    <Button onClick={() => setEditing("new")}>
      <Plus />
      {t("addAccount")}
    </Button>
  );

  return (
    <div className="grid gap-4">
      <div className="flex justify-end">{addButton}</div>
      {accounts.isPending ? (
        <LoadingState />
      ) : accounts.isError ? (
        <ErrorState error={accounts.error} onRetry={() => void accounts.refetch()} />
      ) : accounts.data.length === 0 ? (
        <EmptyState
          icon={<Mail />}
          title={t("accountsEmptyTitle")}
          description={t("accountsEmptyText")}
          action={addButton}
        />
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {accounts.data.map((account) => (
            <AccountCard
              key={account.id}
              account={account}
              onEdit={() => setEditing(account)}
              onDelete={() => setDeleting(account)}
              onSecret={() => (account.hasInboundSecret ? setRotating(account) : void createSecret(account))}
            />
          ))}
        </div>
      )}
      <SystemEmailCard />
      <DraftDialog
        open={editing !== null}
        onClose={() => setEditing(null)}
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl"
      >
        {editing !== null ? (
          <AccountForm account={editing === "new" ? null : editing} onDone={() => setEditing(null)} />
        ) : null}
      </DraftDialog>
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={t("deleteAccountTitle", { name: deleting?.name ?? "" })}
        description={t("deleteAccountText")}
        confirmLabel={tc("delete")}
        destructive
        onConfirm={async () => {
          if (!deleting) return;
          try {
            await remove.mutateAsync(deleting.id);
            toast.success(t("accountDeleted"));
          } catch (error) {
            toast.error(errorMessage(error));
            throw error;
          }
        }}
      />
      <ConfirmDialog
        open={rotating !== null}
        onOpenChange={(open) => !open && setRotating(null)}
        title={t("regenerateSecret")}
        description={t("regenerateText")}
        confirmLabel={tc("confirm")}
        onConfirm={() => (rotating ? createSecret(rotating) : undefined)}
      />
      <SecretDialog secret={secret} onClose={() => setSecret(null)} />
    </div>
  );
}

function AddSuppressionDialog(props: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useT(messages);
  const tc = useT(common);
  const id = useId();
  const add = useAddSuppression();
  const [email, setEmail] = useState("");
  const [reason, setReason] = useState<SuppressionReason>("manual");
  const [fields, setFields] = useState<Record<string, string[]>>({});
  useEffect(() => {
    if (props.open) {
      setEmail("");
      setReason("manual");
      setFields({});
    }
  }, [props.open]);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    try {
      await add.mutateAsync({ email: email.trim(), reason });
      toast.success(t("suppressionAdded"));
      props.onOpenChange(false);
    } catch (error) {
      if (error instanceof ApiError && error.fields) setFields(error.fields);
      toast.error(errorMessage(error));
    }
  };
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={(event) => void submit(event)} className="grid gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>{t("addSuppression")}</DialogTitle>
            <DialogDescription>{t("suppressionsDescription")}</DialogDescription>
          </DialogHeader>
          <Field data-invalid={fields.email ? true : undefined}>
            <FieldLabel htmlFor={`${id}-email`}>{t("suppressionEmail")}</FieldLabel>
            <Input
              id={`${id}-email`}
              type="email"
              inputMode="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              required
              autoFocus
              aria-invalid={fields.email ? true : undefined}
            />
            <FieldError errors={fields.email?.map((message) => ({ message }))} />
          </Field>
          <Field>
            <FieldLabel htmlFor={`${id}-reason`}>{t("reason")}</FieldLabel>
            <Select value={reason} onValueChange={(value) => setReason(value as SuppressionReason)}>
              <SelectTrigger id={`${id}-reason`} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {SUPPRESSION_REASONS.map((item) => (
                  <SelectItem key={item} value={item}>
                    {t(`reasonLabel_${item}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={() => props.onOpenChange(false)}>
              {tc("cancel")}
            </Button>
            <Button type="submit" disabled={add.isPending}>
              {add.isPending ? <Spinner /> : null}
              {t("addSuppression")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function SuppressionsTab({ search }: { search: EmailAccountsSearch }) {
  const t = useT(messages);
  const tc = useT(common);
  const format = useFormatter();
  const navigate = useNavigate({ from: "/admin/email-accounts" });
  const page = search.page ?? 1;
  const pageSize = 50;
  const [query, setQuery] = useUrlSearchText(search.q, (q) => {
    void navigate({
      search: (previous: typeof search) => ({ ...previous, q, page: undefined }),
      replace: true,
    });
  });
  const suppressions = useSuppressions({ q: search.q, reason: search.reason, page, pageSize });
  const remove = useRemoveSuppression();
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<Suppression | null>(null);

  const pages = suppressions.data ? Math.max(1, Math.ceil(suppressions.data.total / pageSize)) : 1;

  return (
    <div className="grid gap-4">
      <p className="text-muted-foreground text-sm">{t("suppressionsDescription")}</p>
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
        <Select
          value={search.reason ?? "all"}
          onValueChange={(value) =>
            void navigate({
              search: (previous: typeof search) => ({
                ...previous,
                reason: value === "all" ? undefined : (value as SuppressionReason),
                page: undefined,
              }),
            })
          }
        >
          <SelectTrigger className="w-full sm:w-48" aria-label={t("reason")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{t("allReasons")}</SelectItem>
            {SUPPRESSION_REASONS.map((item) => (
              <SelectItem key={item} value={item}>
                {t(`reasonLabel_${item}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button className="sm:ml-auto" onClick={() => setAdding(true)}>
          <Plus />
          {t("addSuppression")}
        </Button>
      </div>
      {suppressions.isPending ? (
        <LoadingState />
      ) : suppressions.isError ? (
        <ErrorState error={suppressions.error} onRetry={() => void suppressions.refetch()} />
      ) : suppressions.data.items.length === 0 ? (
        <EmptyState
          icon={<ShieldOff />}
          title={search.q || search.reason ? tc("noResults") : t("suppressionsEmptyTitle")}
          description={t("suppressionsEmptyText")}
        />
      ) : (
        <>
          <div className="rounded-md border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("suppressionEmail")}</TableHead>
                  <TableHead>{t("reason")}</TableHead>
                  <TableHead className="hidden md:table-cell">{t("source")}</TableHead>
                  <TableHead className="hidden sm:table-cell">{t("addedAt")}</TableHead>
                  <TableHead className="text-right">
                    <span className="sr-only">{tc("actions")}</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {suppressions.data.items.map((item) => (
                  <TableRow key={item.addressHash}>
                    <TableCell className="max-w-64 whitespace-normal break-all">
                      {item.email ?? (
                        <span className="text-muted-foreground italic">{t("hiddenAddress")}</span>
                      )}
                    </TableCell>
                    <TableCell>
                      <SuppressionBadge reason={item.reason} />
                    </TableCell>
                    <TableCell className="text-muted-foreground hidden md:table-cell">
                      <code className="text-xs">{item.source}</code>
                    </TableCell>
                    <TableCell className="hidden sm:table-cell">
                      <time dateTime={item.createdAt}>{format.date(item.createdAt)}</time>
                    </TableCell>
                    <TableCell className="text-right">
                      <Button variant="outline" size="sm" onClick={() => setRemoving(item)}>
                        {t("allow")}
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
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
      <AddSuppressionDialog open={adding} onOpenChange={setAdding} />
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        title={t("removeSuppressionTitle", { email: removing?.email ?? t("hiddenAddress") })}
        description={t("removeSuppressionText")}
        confirmLabel={t("allow")}
        onConfirm={async () => {
          if (!removing) return;
          try {
            await remove.mutateAsync(removing.addressHash);
            toast.success(t("suppressionRemoved"));
          } catch (error) {
            toast.error(errorMessage(error));
            throw error;
          }
        }}
      />
    </div>
  );
}

/** /admin/email-accounts: email accounts (SMTP, IMAP, webhook), the system email and the suppression list. */
export function EmailAccountsPage({ search }: { search: EmailAccountsSearch }) {
  const t = useT(messages);
  const navigate = useNavigate({ from: "/admin/email-accounts" });
  if (useMe().user.role !== "superadmin") {
    return (
      <Page>
        <PageHeader title={t("suppressionsTab")} />
        <SuppressionsTab search={search} />
      </Page>
    );
  }
  const tab = search.tab ?? "accounts";
  return (
    <Page>
      <PageHeader title={t("accountsTitle")} description={t("accountsDescription")} />
      <Tabs
        value={tab}
        onValueChange={(value) =>
          void navigate({ search: { tab: value === "suppressions" ? "suppressions" : undefined } })
        }
      >
        <TabsList>
          <TabsTrigger value="accounts">{t("accountsTab")}</TabsTrigger>
          <TabsTrigger value="suppressions">{t("suppressionsTab")}</TabsTrigger>
        </TabsList>
        <TabsContent value="accounts" className="mt-4">
          <AccountsTab />
        </TabsContent>
        <TabsContent value="suppressions" className="mt-4">
          <SuppressionsTab search={search} />
        </TabsContent>
      </Tabs>
    </Page>
  );
}
