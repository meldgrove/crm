import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { ArrowLeft, ImageOff, Reply } from "lucide-react";
import type { EmailDetail, EmailSummary } from "@crm/shared/api/email";
import { Page, PageHeader } from "@meldgrove/ui/page";
import { ErrorState, LoadingState } from "@meldgrove/ui/states";
import { Alert, AlertDescription } from "@meldgrove/ui/alert";
import { Badge } from "@meldgrove/ui/badge";
import { Button } from "@meldgrove/ui/button";
import { useFormatter, useHasRole } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { ApiError } from "@/lib/api";
import { loadFailed } from "@/lib/records";
import { common } from "@/i18n/common";
import { cn } from "@meldgrove/ui/utils";
import { useEmail } from "../api";
import { messages } from "../messages";
import { EmailFrame } from "../components/email-frame";
import { EmailStatusBadge, formatAddress } from "../components/labels";
import { useComposeEmail } from "../compose";

function AddressLine(props: { label: string; addresses: { email: string; name?: string | null }[] }) {
  if (props.addresses.length === 0) return null;
  return (
    <div className="contents">
      <dt className="text-muted-foreground">{props.label}</dt>
      <dd className="min-w-0 break-words">{props.addresses.map(formatAddress).join(", ")}</dd>
    </div>
  );
}

function ThreadList(props: { thread: EmailSummary[]; currentId: string }) {
  const t = useT(messages);
  const format = useFormatter();
  if (props.thread.length < 2) return null;
  return (
    <section aria-labelledby="email-thread" className="grid gap-2">
      <h2 id="email-thread" className="text-base font-semibold">
        {t("thread")}{" "}
        <span className="text-muted-foreground font-normal">
          · {t("threadCount", { count: props.thread.length })}
        </span>
      </h2>
      <ol className="divide-y rounded-md border">
        {props.thread.map((item) => {
          const current = item.id === props.currentId;
          return (
            <li key={item.id}>
              <Link
                to="/emails/$id"
                params={{ id: item.id }}
                aria-current={current ? "page" : undefined}
                className={cn(
                  "hover:bg-muted/50 focus-visible:ring-ring/50 grid gap-0.5 px-4 py-2 text-sm outline-none focus-visible:ring-[3px]",
                  current && "bg-muted",
                )}
              >
                <span className="flex items-baseline gap-2">
                  <span className="min-w-0 flex-1 truncate font-medium">{formatAddress(item.from)}</span>
                  <time className="text-muted-foreground shrink-0 text-xs" dateTime={item.occurredAt}>
                    {format.dateTime(item.occurredAt)}
                  </time>
                </span>
                <span className="text-muted-foreground line-clamp-1">
                  {item.snippet || item.subject || t("noSubject")}
                </span>
              </Link>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function EmailView({ email, onShowImages }: { email: EmailDetail; onShowImages: () => void }) {
  const t = useT(messages);
  const format = useFormatter();
  const canReply = useHasRole("member") && email.direction === "inbound";
  const compose = useComposeEmail({ available: canReply });
  const reply = () =>
    compose.open({
      to: [{ email: email.from.email, name: email.from.name }],
      subject: /^(re|aw):/i.test(email.subject ?? "")
        ? (email.subject ?? "")
        : `Re: ${email.subject ?? ""}`.trim(),
      inReplyToEmailId: email.id,
    });

  return (
    <>
      <PageHeader
        title={email.subject || t("noSubject")}
        actions={
          canReply ? (
            <Button onClick={reply}>
              <Reply />
              {t("reply")}
            </Button>
          ) : null
        }
      />
      <div className="flex flex-wrap items-center gap-2">
        <EmailStatusBadge status={email.status} />
        <Badge variant="outline">{t(`origin_${email.origin}`)}</Badge>
        {email.user ? (
          <span className="text-muted-foreground text-sm">
            {email.direction === "outbound"
              ? t("sentBy", { name: email.user.label })
              : t("receivedBy", { name: email.user.label })}
          </span>
        ) : null}
      </div>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
        <AddressLine label={t("from")} addresses={[email.from]} />
        <AddressLine label={t("to")} addresses={email.to} />
        <AddressLine label={t("cc")} addresses={email.cc} />
        <div className="contents">
          <dt className="text-muted-foreground">{t("date")}</dt>
          <dd>
            <time dateTime={email.occurredAt}>{format.dateTime(email.occurredAt)}</time>
            {email.openedAt ? (
              <span className="text-muted-foreground">
                {" "}
                · {t("opened", { date: format.dateTime(email.openedAt) })}
              </span>
            ) : null}
            {email.clickedAt ? (
              <span className="text-muted-foreground">
                {" "}
                · {t("clicked", { date: format.dateTime(email.clickedAt) })}
              </span>
            ) : null}
          </dd>
        </div>
        {email.contacts.length > 0 ? (
          <div className="contents">
            <dt className="text-muted-foreground">{t("contacts")}</dt>
            <dd className="flex flex-wrap gap-1">
              {email.contacts.map((contact) => (
                <Badge key={contact.id} variant="secondary" asChild>
                  <Link to="/contacts/$id" params={{ id: contact.id }}>
                    {contact.label}
                  </Link>
                </Badge>
              ))}
            </dd>
          </div>
        ) : null}
        {email.error ? (
          <div className="contents">
            <dt className="text-muted-foreground">{t("error")}</dt>
            <dd className="text-destructive break-words">{email.error}</dd>
          </div>
        ) : null}
      </dl>
      {email.remoteImagesBlocked ? (
        <Alert>
          <ImageOff />
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            <span>{t("imagesBlocked")}</span>
            <Button variant="outline" size="sm" onClick={onShowImages}>
              {t("loadImages")}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      {email.bodyHtml ? (
        <EmailFrame html={email.bodyHtml} title={t("emailFrame")} />
      ) : email.bodyText ? (
        <section aria-label={t("plainText")} className="bg-card rounded-md border p-4">
          <pre className="font-sans text-sm break-words whitespace-pre-wrap">{email.bodyText}</pre>
        </section>
      ) : (
        <p className="text-muted-foreground text-sm">{t("noBody")}</p>
      )}
      <ThreadList thread={email.thread} currentId={email.id} />
      {compose.dialog}
    </>
  );
}

/** /emails/$id: one message (sanitized HTML in a sandboxed frame) and its conversation. */
export function EmailDetailPage({ id }: { id: string }) {
  const t = useT(messages);
  const tc = useT(common);
  const [remoteImages, setRemoteImages] = useState(false);
  const email = useEmail(id, remoteImages);
  return (
    <Page className="max-w-4xl">
      <div>
        <Button variant="ghost" size="sm" asChild className="-ml-2">
          <Link to="/emails">
            <ArrowLeft />
            {t("back")}
          </Link>
        </Button>
      </div>
      {email.isPending ? (
        <LoadingState />
      ) : loadFailed(email) ? (
        email.error instanceof ApiError && email.error.status === 404 ? (
          <ErrorState error={new Error(tc("notFoundText"))} />
        ) : (
          <ErrorState error={email.error} onRetry={() => void email.refetch()} />
        )
      ) : (
        <EmailView key={email.data.id} email={email.data} onShowImages={() => setRemoteImages(true)} />
      )}
    </Page>
  );
}
