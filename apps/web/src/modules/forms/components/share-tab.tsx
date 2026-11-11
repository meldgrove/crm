import { useId, useState } from "react";
import { ExternalLink, Users } from "lucide-react";
import type { Form } from "@crm/shared/api/forms";
import { levelAtLeast } from "@crm/shared/roles";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ShareDialog } from "@/components/records/share-dialog";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { messages } from "../messages";
import { embedSnippet } from "../lib";
import { CopyButton } from "./labels";

/** The Share tab: the public link, the embed code, and who can see the form. */
export function ShareTab({ form }: { form: Form }) {
  const t = useT(messages);
  const tc = useT(common);
  const id = useId();
  const [sharing, setSharing] = useState(false);
  const snippet = embedSnippet(form.publicUrl, form.title);
  const notice = form.status === "draft" ? t("draftLink") : form.status === "closed" ? t("closedLink") : null;

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>
            <h2>{t("publicLink")}</h2>
          </CardTitle>
          <CardDescription>{t("publicLinkText")}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {notice ? (
            <Alert>
              <AlertDescription>{notice}</AlertDescription>
            </Alert>
          ) : null}
          <Field>
            <FieldLabel htmlFor={`${id}-link`} className="sr-only">
              {t("publicLink")}
            </FieldLabel>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Input
                id={`${id}-link`}
                value={form.publicUrl}
                readOnly
                className="font-mono text-sm"
                onFocus={(event) => event.target.select()}
              />
              <div className="flex gap-2">
                <CopyButton text={form.publicUrl} label={t("copyLink")} />
                {form.status !== "draft" ? (
                  <Button variant="outline" asChild>
                    <a href={form.publicUrl} target="_blank" rel="noreferrer">
                      <ExternalLink />
                      {t("openPage")}
                    </a>
                  </Button>
                ) : null}
              </div>
            </div>
          </Field>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>
            <h2>{t("embed")}</h2>
          </CardTitle>
          <CardDescription>{t("embedText")}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <Field>
            <FieldLabel htmlFor={`${id}-embed`}>{t("embedCode")}</FieldLabel>
            <Textarea
              id={`${id}-embed`}
              value={snippet}
              readOnly
              rows={4}
              className="font-mono text-xs break-all"
              onFocus={(event) => event.target.select()}
            />
          </Field>
          <div>
            <CopyButton text={snippet} />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>
            <h2>{t("access")}</h2>
          </CardTitle>
          <CardDescription>{t("accessText")}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-muted-foreground">{tc("owner")}</dt>
            <dd>{form.owner?.label ?? t("noOwner")}</dd>
            <dt className="text-muted-foreground">{tc("team")}</dt>
            <dd>{form.team?.label ?? t("noTeam")}</dd>
          </dl>
          <div>
            <Button type="button" variant="outline" onClick={() => setSharing(true)}>
              <Users />
              {levelAtLeast(form.access, "manage") ? t("manageAccess") : tc("share")}
            </Button>
          </div>
        </CardContent>
      </Card>
      <ShareDialog
        entityType="form"
        ids={[form.id]}
        name={form.title}
        open={sharing}
        onOpenChange={setSharing}
      />
    </div>
  );
}
