import { Fragment, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { ExternalLink, KeyRound, Webhook } from "lucide-react";
import { scopesByResource } from "@crm/shared/api/api-keys";
import { WEBHOOK_HEADERS } from "@crm/shared/webhooks";
import { Page, PageHeader } from "@/components/layout/page";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useT } from "@/i18n";
import { developerMessages, messages, resourceKey } from "./messages";
import { CopyButton } from "./components/secret-reveal";
import { createExample, errorExample, listExample, verifyExample, webhookPayloadExample } from "./examples";

/** Renders `code` spans in translated text. */
function Prose({ children }: { children: string }) {
  return (
    <p className="text-sm leading-relaxed">
      {children.split("`").map((part, index) =>
        index % 2 === 1 ? (
          <code key={index} className="bg-muted rounded px-1 py-0.5 font-mono text-xs">
            {part}
          </code>
        ) : (
          <Fragment key={index}>{part}</Fragment>
        ),
      )}
    </p>
  );
}

function CodeBlock({ code, label }: { code: string; label: string }) {
  return (
    <figure className="relative min-w-0">
      <figcaption className="sr-only">{label}</figcaption>
      <pre className="bg-muted overflow-x-auto rounded-md p-3 pr-10 font-mono text-xs leading-relaxed">
        <code>{code}</code>
      </pre>
      <div className="absolute top-2 right-2">
        <CopyButton value={code} />
      </div>
    </figure>
  );
}

function Section(props: { title: string; description?: string; children: ReactNode }) {
  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle>
          <h2>{props.title}</h2>
        </CardTitle>
        {props.description ? <CardDescription>{props.description}</CardDescription> : null}
      </CardHeader>
      <CardContent className="grid min-w-0 gap-4">{props.children}</CardContent>
    </Card>
  );
}

/** /admin/api: how to use the REST API and webhooks. */
export function DeveloperPage() {
  const t = useT(developerMessages);
  const tk = useT(messages);
  const origin = window.location.origin;
  const baseUrl = `${origin}/api/v1`;

  return (
    <Page className="max-w-4xl">
      <PageHeader
        title={t("title")}
        description={t("description")}
        actions={
          <>
            <Button variant="outline" asChild>
              <Link to="/admin/api-keys">
                <KeyRound />
                {t("manageKeys")}
              </Link>
            </Button>
            <Button variant="outline" asChild>
              <Link to="/admin/webhooks">
                <Webhook />
                {t("manageWebhooks")}
              </Link>
            </Button>
          </>
        }
      />

      <Section title={t("baseTitle")}>
        <Prose>{t("baseText")}</Prose>
        <div className="grid gap-2">
          <Label htmlFor="api-base-url">{t("baseUrl")}</Label>
          <InputGroup>
            <InputGroupInput
              id="api-base-url"
              readOnly
              value={baseUrl}
              className="font-mono text-xs"
              onFocus={(event) => event.currentTarget.select()}
            />
            <InputGroupAddon align="inline-end">
              <CopyButton value={baseUrl} />
            </InputGroupAddon>
          </InputGroup>
        </div>
        <div>
          <Button variant="outline" asChild>
            <a href="/api/v1/openapi.json" target="_blank" rel="noreferrer">
              <ExternalLink />
              {t("openapi")}
            </a>
          </Button>
        </div>
        <Prose>{t("mcpText", { url: `\`${origin}/mcp\`` })}</Prose>
      </Section>

      <Section title={t("authTitle")}>
        <Prose>{t("authText")}</Prose>
        <CodeBlock code={listExample(baseUrl)} label="curl" />
        <Prose>{t("authErrors")}</Prose>
      </Section>

      <Section title={t("scopesTitle")}>
        <Prose>{t("scopesText")}</Prose>
        <div className="rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{tk("resource")}</TableHead>
                <TableHead>{t("scopeRead")}</TableHead>
                <TableHead>{t("scopeWrite")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {scopesByResource().map((group) => (
                <TableRow key={group.resource}>
                  <TableCell>{tk(resourceKey(group.resource))}</TableCell>
                  <TableCell>{group.read ? <code className="text-xs">{group.read}</code> : "–"}</TableCell>
                  <TableCell>{group.write ? <code className="text-xs">{group.write}</code> : "–"}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </Section>

      <Section title={t("requestsTitle")}>
        <Prose>{t("requestsText")}</Prose>
        <Prose>{t("paginationText")}</Prose>
        <Prose>{t("errorsText")}</Prose>
        <CodeBlock code={errorExample} label="JSON" />
      </Section>

      <Section title={t("idempotencyTitle")}>
        <Prose>{t("idempotencyText")}</Prose>
        <CodeBlock code={createExample(baseUrl)} label="curl" />
        <Prose>{t("idempotencyRules")}</Prose>
      </Section>

      <Section title={t("limitsTitle")}>
        <Prose>{t("limitsText")}</Prose>
      </Section>

      <Section title={t("webhooksTitle")}>
        <Prose>{t("webhooksText")}</Prose>
        <dl className="grid gap-2 text-sm sm:grid-cols-[auto_1fr] sm:gap-x-4">
          {(
            [
              [WEBHOOK_HEADERS.id, t("headerId")],
              [WEBHOOK_HEADERS.topic, t("headerTopic")],
              [WEBHOOK_HEADERS.timestamp, t("headerTimestamp")],
              [WEBHOOK_HEADERS.signature, t("headerSignature")],
            ] as const
          ).map(([header, text]) => (
            <Fragment key={header}>
              <dt>
                <code className="font-mono text-xs">{header}</code>
              </dt>
              <dd className="text-muted-foreground mb-2 sm:mb-0">
                <Prose>{text}</Prose>
              </dd>
            </Fragment>
          ))}
        </dl>
        <CodeBlock code={webhookPayloadExample} label="JSON" />
        <Prose>{t("verifyText")}</Prose>
        <CodeBlock code={verifyExample} label="JavaScript" />
        <Prose>{t("retriesText")}</Prose>
      </Section>
    </Page>
  );
}
