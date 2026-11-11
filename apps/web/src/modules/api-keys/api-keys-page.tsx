import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { BookOpen, KeyRound, MoreHorizontal, Pencil, Plus, ShieldOff } from "lucide-react";
import { toast } from "sonner";
import type { ApiKey, ApiKeyStatus } from "@crm/shared/api/api-keys";
import { Page, PageHeader } from "@/components/layout/page";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { ConfirmDialog } from "@/components/records/confirm-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useFormatter } from "@/hooks/use-me";
import { errorMessage } from "@/lib/api";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { useApiKeys, useRevokeApiKey } from "./api";
import { messages, type MessageKey } from "./messages";
import { CreateApiKeyDialog } from "./components/create-api-key-dialog";
import { EditApiKeyDialog } from "./components/edit-api-key-dialog";

const STATUS: Record<ApiKeyStatus, { label: MessageKey; variant: "secondary" | "outline" | "destructive" }> =
  {
    active: { label: "statusActive", variant: "secondary" },
    expired: { label: "statusExpired", variant: "outline" },
    revoked: { label: "statusRevoked", variant: "destructive" },
  };

const ROLE_LABEL: Record<string, MessageKey> = {
  viewer: "roleViewer",
  member: "roleMember",
  manager: "roleManager",
};

function ScopeList({ apiKey }: { apiKey: ApiKey }) {
  const t = useT(messages);
  const count = t("scopeCount", { count: apiKey.scopes.length });
  return (
    <Popover>
      <PopoverTrigger asChild>
        {/* The name starts with the visible text, so voice control finds the button by what it shows. */}
        <Button variant="outline" size="xs" aria-label={`${count}: ${apiKey.name}`}>
          {count}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-64">
        <ul className="grid gap-1 font-mono text-xs">
          {apiKey.scopes.map((scope) => (
            <li key={scope}>{scope}</li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

function KeyRow(props: { apiKey: ApiKey; onEdit: () => void; onRevoke: () => void }) {
  const t = useT(messages);
  const format = useFormatter();
  const { apiKey } = props;
  const status = STATUS[apiKey.status];
  return (
    <TableRow>
      <TableCell className="max-w-72 align-top whitespace-normal">
        <div className="font-medium break-words">{apiKey.name}</div>
        {apiKey.description ? (
          <div className="text-muted-foreground line-clamp-2 text-xs">{apiKey.description}</div>
        ) : null}
        <code className="text-muted-foreground text-xs">{apiKey.prefix}…</code>
      </TableCell>
      <TableCell className="align-top">
        <Badge variant={status.variant}>{t(status.label)}</Badge>
      </TableCell>
      <TableCell className="hidden align-top sm:table-cell">
        {ROLE_LABEL[apiKey.role] ? t(ROLE_LABEL[apiKey.role]!) : apiKey.role}
      </TableCell>
      <TableCell className="hidden align-top md:table-cell">
        <ScopeList apiKey={apiKey} />
      </TableCell>
      <TableCell className="hidden align-top md:table-cell">
        {apiKey.lastUsedAt ? (
          <time dateTime={apiKey.lastUsedAt} title={format.dateTime(apiKey.lastUsedAt)}>
            {format.relative(apiKey.lastUsedAt)}
          </time>
        ) : (
          <span className="text-muted-foreground">{t("never")}</span>
        )}
      </TableCell>
      <TableCell className="hidden align-top lg:table-cell">
        {apiKey.expiresAt ? (
          <time dateTime={apiKey.expiresAt}>{format.date(apiKey.expiresAt)}</time>
        ) : (
          <span className="text-muted-foreground">{t("noExpiry")}</span>
        )}
      </TableCell>
      <TableCell className="hidden align-top whitespace-normal lg:table-cell">
        {apiKey.createdBy ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <span>{apiKey.createdBy.name}</span>
            {!apiKey.createdBy.isActive ? (
              <Badge variant="outline" title={t("creatorDeactivatedHint")}>
                {t("creatorDeactivated")}
                <span className="sr-only">: {t("creatorDeactivatedHint")}</span>
              </Badge>
            ) : null}
          </div>
        ) : (
          <span className="text-muted-foreground">{t("unknownCreator")}</span>
        )}
      </TableCell>
      <TableCell className="text-right align-top">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label={t("actionsFor", { name: apiKey.name })}>
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={props.onEdit}>
              <Pencil />
              {t("edit")}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              variant="destructive"
              disabled={apiKey.status === "revoked"}
              onSelect={props.onRevoke}
            >
              <ShieldOff />
              {t("revoke")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </TableCell>
    </TableRow>
  );
}

/** /admin/api-keys: create, rename and revoke API keys. */
export function ApiKeysPage() {
  const t = useT(messages);
  const tc = useT(common);
  const keys = useApiKeys();
  const revoke = useRevokeApiKey();
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<ApiKey | null>(null);
  const [revoking, setRevoking] = useState<ApiKey | null>(null);

  const confirmRevoke = async () => {
    if (!revoking) return;
    try {
      await revoke.mutateAsync(revoking.id);
      toast.success(t("revoked"));
    } catch (error) {
      toast.error(errorMessage(error));
      throw error;
    }
  };

  const createButton = (
    <Button onClick={() => setCreating(true)}>
      <Plus />
      {t("create")}
    </Button>
  );

  return (
    <Page>
      <PageHeader
        title={t("title")}
        description={t("description")}
        actions={
          <>
            <Button variant="outline" asChild>
              <Link to="/admin/api">
                <BookOpen />
                {t("developerDocs")}
              </Link>
            </Button>
            {createButton}
          </>
        }
      />
      {keys.isPending ? (
        <LoadingState />
      ) : keys.isError ? (
        <ErrorState error={keys.error} onRetry={() => void keys.refetch()} />
      ) : keys.data.items.length === 0 ? (
        <EmptyState
          icon={<KeyRound />}
          title={t("emptyTitle")}
          description={t("emptyText")}
          action={createButton}
        />
      ) : (
        <div className="rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("name")}</TableHead>
                <TableHead>{t("status")}</TableHead>
                <TableHead className="hidden sm:table-cell">{t("role")}</TableHead>
                <TableHead className="hidden md:table-cell">{t("scopes")}</TableHead>
                <TableHead className="hidden md:table-cell">{t("lastUsed")}</TableHead>
                <TableHead className="hidden lg:table-cell">{t("expires")}</TableHead>
                <TableHead className="hidden lg:table-cell">{t("createdBy")}</TableHead>
                <TableHead className="text-right">
                  <span className="sr-only">{tc("actions")}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {keys.data.items.map((apiKey) => (
                <KeyRow
                  key={apiKey.id}
                  apiKey={apiKey}
                  onEdit={() => setEditing(apiKey)}
                  onRevoke={() => setRevoking(apiKey)}
                />
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      <CreateApiKeyDialog open={creating} onOpenChange={setCreating} />
      <EditApiKeyDialog apiKey={editing} onOpenChange={(open) => !open && setEditing(null)} />
      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(open) => !open && setRevoking(null)}
        title={t("revokeTitle", { name: revoking?.name ?? "" })}
        description={t("revokeText")}
        confirmLabel={t("revoke")}
        destructive
        onConfirm={confirmRevoke}
      />
    </Page>
  );
}
