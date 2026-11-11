import { useEffect, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { ArrowDownLeft, ArrowUpRight, FileText, Mail, PenLine, Search } from "lucide-react";
import type { EmailDirection, EmailSummary } from "@crm/shared/api/email";
import { Page, PageHeader } from "@/components/layout/page";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useFormatter, useHasRole } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { useEmails } from "../api";
import { messages } from "../messages";
import { EmailStatusBadge, formatAddress } from "../components/labels";
import { useComposeEmail } from "../components/compose-email-dialog";
import { useDebounced } from "../components/recipient-input";

export type EmailsSearch = { q?: string; direction?: EmailDirection; page?: number };

const PAGE_SIZE = 50;

function EmailRow({ email }: { email: EmailSummary }) {
  const t = useT(messages);
  const format = useFormatter();
  const outbound = email.direction === "outbound";
  const counterpart = outbound ? email.to.map(formatAddress).join(", ") || "—" : formatAddress(email.from);
  return (
    <li>
      <Link
        to="/emails/$id"
        params={{ id: email.id }}
        className="hover:bg-muted/50 focus-visible:ring-ring/50 flex gap-3 px-4 py-3 outline-none focus-visible:ring-[3px]"
      >
        <span
          className="bg-muted text-muted-foreground mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full"
          aria-hidden
        >
          {outbound ? <ArrowUpRight className="size-4" /> : <ArrowDownLeft className="size-4" />}
        </span>
        <span className="grid min-w-0 flex-1 gap-0.5">
          <span className="flex min-w-0 items-baseline gap-2">
            <span className="min-w-0 flex-1 truncate font-medium">{email.subject || t("noSubject")}</span>
            <time
              className="text-muted-foreground shrink-0 text-xs"
              dateTime={email.occurredAt}
              title={format.dateTime(email.occurredAt)}
            >
              {format.date(email.occurredAt)}
            </time>
          </span>
          <span className="text-muted-foreground truncate text-sm">
            <span className="sr-only">{outbound ? t("to") : t("from")}: </span>
            {counterpart}
          </span>
          {email.snippet ? (
            <span className="text-muted-foreground line-clamp-1 text-xs">{email.snippet}</span>
          ) : null}
          <span className="mt-1 flex flex-wrap items-center gap-1">
            <EmailStatusBadge status={email.status} />
            {email.origin !== "sent" ? <Badge variant="outline">{t(`origin_${email.origin}`)}</Badge> : null}
            {email.contacts.slice(0, 3).map((contact) => (
              <Badge key={contact.id} variant="secondary" className="max-w-40 truncate">
                {contact.label}
              </Badge>
            ))}
            {email.contacts.length > 3 ? (
              <Badge variant="secondary">+{email.contacts.length - 3}</Badge>
            ) : null}
          </span>
        </span>
      </Link>
    </li>
  );
}

/** /emails: the email log, newest first, with search and direction filter. */
export function EmailsPage({ search }: { search: EmailsSearch }) {
  const t = useT(messages);
  const tc = useT(common);
  const navigate = useNavigate({ from: "/emails" });
  const canSend = useHasRole("member");
  const compose = useComposeEmail();
  const [query, setQuery] = useState(search.q ?? "");
  const debounced = useDebounced(query, 300);
  const page = search.page ?? 1;
  const emails = useEmails({ q: search.q, direction: search.direction, page, pageSize: PAGE_SIZE });

  useEffect(() => {
    if ((debounced || undefined) !== search.q) {
      void navigate({
        search: (previous: typeof search) => ({ ...previous, q: debounced || undefined, page: undefined }),
        replace: true,
      });
    }
  }, [debounced, search.q, navigate]);

  const pages = emails.data ? Math.max(1, Math.ceil(emails.data.total / PAGE_SIZE)) : 1;
  const setPage = (next: number) =>
    void navigate({
      search: (previous: typeof search) => ({ ...previous, page: next > 1 ? next : undefined }),
    });

  return (
    <Page>
      <PageHeader
        title={t("title")}
        description={t("description")}
        actions={
          <>
            <Button variant="outline" asChild>
              <Link to="/emails/templates">
                <FileText />
                {t("templates")}
              </Link>
            </Button>
            {canSend ? (
              <Button onClick={() => compose.open()}>
                <PenLine />
                {t("write")}
              </Button>
            ) : null}
          </>
        }
      />
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <InputGroup className="sm:max-w-sm">
          <InputGroupAddon>
            <Search />
          </InputGroupAddon>
          <InputGroupInput
            type="search"
            aria-label={tc("search")}
            placeholder={t("searchPlaceholder")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </InputGroup>
        <ToggleGroup
          type="single"
          variant="outline"
          aria-label={t("direction")}
          value={search.direction ?? "all"}
          onValueChange={(value) =>
            void navigate({
              search: (previous: typeof search) => ({
                ...previous,
                direction: value === "outbound" || value === "inbound" ? value : undefined,
                page: undefined,
              }),
            })
          }
        >
          <ToggleGroupItem value="all">{t("allDirections")}</ToggleGroupItem>
          <ToggleGroupItem value="outbound">{t("outbound")}</ToggleGroupItem>
          <ToggleGroupItem value="inbound">{t("inbound")}</ToggleGroupItem>
        </ToggleGroup>
      </div>
      {emails.isPending ? (
        <LoadingState />
      ) : emails.isError ? (
        <ErrorState error={emails.error} onRetry={() => void emails.refetch()} />
      ) : emails.data.items.length === 0 ? (
        <EmptyState
          icon={<Mail />}
          title={search.q ? tc("noResults") : t("emptyTitle")}
          description={t("emptyText")}
        />
      ) : (
        <>
          <ul className="divide-y rounded-md border">
            {emails.data.items.map((email) => (
              <EmailRow key={email.id} email={email} />
            ))}
          </ul>
          {pages > 1 ? (
            <nav className="flex items-center justify-between gap-2" aria-label={tc("page", { page, pages })}>
              <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>
                {tc("back")}
              </Button>
              <span className="text-muted-foreground text-sm">{tc("page", { page, pages })}</span>
              <Button variant="outline" size="sm" disabled={page >= pages} onClick={() => setPage(page + 1)}>
                {tc("next")}
              </Button>
            </nav>
          ) : null}
        </>
      )}
      {compose.dialog}
    </Page>
  );
}
