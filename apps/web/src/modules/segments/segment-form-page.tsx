import { useId, useState, type FormEvent } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import type { SegmentType } from "@crm/shared/api/segments";
import { EMPTY_FILTER, type FilterState } from "@crm/shared/filters";
import { Page, PageHeader } from "@meldgrove/ui/page";
import { Button } from "@meldgrove/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@meldgrove/ui/card";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@meldgrove/ui/field";
import { Input } from "@meldgrove/ui/input";
import { RadioGroup, RadioGroupItem } from "@meldgrove/ui/radio-group";
import { Spinner } from "@meldgrove/ui/spinner";
import { Textarea } from "@meldgrove/ui/textarea";
import { TeamPicker } from "@/components/records/pickers";
import { useFieldCatalog } from "@/components/records/hooks";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { ApiError, errorMessage } from "@/lib/api";
import { cleanFilter, hasUnfinishedRule, type Ref } from "@/lib/records";
import { useCreateSegment } from "./api";
import { ConditionsEditor } from "./components/conditions-editor";
import { segmentMessages } from "./messages";

const errorsOf = (messages?: string[]) => messages?.map((message) => ({ message }));

/** /segments/new: name, type, team, and the conditions of a dynamic segment with a live count. */
export function SegmentFormPage() {
  const t = useT(segmentMessages);
  const tc = useT(common);
  const ids = useId();
  const navigate = useNavigate();
  const create = useCreateSegment();
  const catalog = useFieldCatalog("contact");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [type, setType] = useState<SegmentType>("static");
  const [team, setTeam] = useState<Ref | null>(null);
  const [filters, setFilters] = useState<FilterState>(EMPTY_FILTER);
  const [fields, setFields] = useState<Record<string, string[]>>({});

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) {
      setFields({ name: [t("nameRequired")] });
      return;
    }
    const contactFields = catalog.data?.fields ?? [];
    if (type === "dynamic" && hasUnfinishedRule(filters, contactFields)) {
      setFields({ filters: [t("unfinishedConditions")] });
      return;
    }
    setFields({});
    try {
      const segment = await create.mutateAsync({
        name: name.trim(),
        description: description.trim() || null,
        type,
        teamId: team?.id ?? null,
        filters: type === "dynamic" ? cleanFilter(filters, contactFields) : undefined,
      });
      toast.success(t("created"));
      void navigate({ to: "/segments/$id", params: { id: segment.id } });
    } catch (error) {
      if (error instanceof ApiError && error.fields) setFields(error.fields);
      toast.error(errorMessage(error));
    }
  };

  return (
    <Page className="max-w-3xl">
      <PageHeader title={t("newTitle")} />
      <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-6" noValidate>
        <Card>
          <CardContent>
            <FieldGroup>
              <Field data-invalid={fields.name ? true : undefined}>
                <FieldLabel htmlFor={`${ids}-name`}>{t("name")}</FieldLabel>
                <Input
                  id={`${ids}-name`}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  maxLength={200}
                  required
                  autoFocus
                  aria-invalid={fields.name ? true : undefined}
                />
                <FieldError errors={errorsOf(fields.name)} />
              </Field>
              <Field>
                <FieldLabel htmlFor={`${ids}-description`}>
                  {t("descriptionLabel")}{" "}
                  <span className="text-muted-foreground font-normal">({tc("optional")})</span>
                </FieldLabel>
                <Textarea
                  id={`${ids}-description`}
                  value={description}
                  onChange={(event) => setDescription(event.target.value)}
                  maxLength={2000}
                  rows={2}
                />
              </Field>
              <FieldSet>
                <FieldLegend variant="label">{t("type")}</FieldLegend>
                <RadioGroup value={type} onValueChange={(value) => setType(value as SegmentType)}>
                  {(["static", "dynamic"] as const).map((option) => (
                    <Field key={option} orientation="horizontal">
                      <RadioGroupItem value={option} id={`${ids}-type-${option}`} />
                      <FieldContent>
                        <FieldLabel htmlFor={`${ids}-type-${option}`}>{t(`type_${option}`)}</FieldLabel>
                        <FieldDescription>
                          {option === "static" ? t("typeStaticHint") : t("typeDynamicHint")}
                        </FieldDescription>
                      </FieldContent>
                    </Field>
                  ))}
                </RadioGroup>
              </FieldSet>
              <Field data-invalid={fields.teamId ? true : undefined}>
                <FieldLabel htmlFor={`${ids}-team`}>
                  {t("team")} <span className="text-muted-foreground font-normal">({tc("optional")})</span>
                </FieldLabel>
                <TeamPicker id={`${ids}-team`} value={team} onChange={setTeam} noneLabel={t("noTeam")} />
                <FieldError errors={errorsOf(fields.teamId)} />
              </Field>
            </FieldGroup>
          </CardContent>
        </Card>
        {type === "dynamic" ? (
          <Card>
            <CardHeader>
              <CardTitle>{t("conditions")}</CardTitle>
              <CardDescription>{t("conditionsHint")}</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-2">
              <ConditionsEditor value={filters} onChange={setFilters} />
              <FieldError errors={errorsOf(fields.filters)} />
            </CardContent>
          </Card>
        ) : null}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" asChild>
            <Link to="/segments">{tc("cancel")}</Link>
          </Button>
          <Button type="submit" disabled={create.isPending}>
            {create.isPending ? <Spinner /> : null}
            {t("createSegment")}
          </Button>
        </div>
      </form>
    </Page>
  );
}
