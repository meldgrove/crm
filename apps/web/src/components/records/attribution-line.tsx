import type { Actor } from "@crm/shared/attribution";
import { useFormatter } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { cn } from "@meldgrove/ui/utils";
import { useActorLabel } from "./field-value";
import { recordMessages } from "./messages";

function When({ value }: { value: string | null | undefined }) {
  const format = useFormatter();
  if (!value) return null;
  return (
    <time dateTime={value} title={format.dateTime(value)} className="whitespace-nowrap">
      {format.relative(value)} <span className="text-muted-foreground">({format.dateTime(value)})</span>
    </time>
  );
}

export type AttributionLineProps = {
  createdBy?: Actor | null;
  createdAt?: string | null;
  updatedBy?: Actor | null;
  updatedAt?: string | null;
  className?: string;
};

/** "Created by … (when) · Last edited by … (when)" with relative and absolute times. */
export function AttributionLine({
  createdBy,
  createdAt,
  updatedBy,
  updatedAt,
  className,
}: AttributionLineProps) {
  const t = useT(recordMessages);
  const actorLabel = useActorLabel();
  return (
    <p
      className={cn(
        "text-muted-foreground flex flex-col gap-0.5 text-xs sm:flex-row sm:flex-wrap sm:gap-x-3",
        className,
      )}
    >
      <span>
        {t("createdByLine", { actor: actorLabel(createdBy) })} · <When value={createdAt} />
      </span>
      <span>
        {t("updatedByLine", { actor: actorLabel(updatedBy) })} · <When value={updatedAt} />
      </span>
    </p>
  );
}
