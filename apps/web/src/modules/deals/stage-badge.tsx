import type { StageKind } from "@crm/shared/api/deals";
import type { OptionColor } from "@crm/shared/custom-fields";
import { Badge } from "@meldgrove/ui/badge";
import { optionColorClass } from "@/components/records/field-value";
import { useT } from "@/i18n";
import { cn } from "@meldgrove/ui/utils";
import { dealMessages } from "./messages";

const DOT_CLASSES: Record<OptionColor, string> = {
  gray: "bg-gray-400",
  blue: "bg-blue-500",
  green: "bg-green-600",
  amber: "bg-amber-500",
  red: "bg-red-600",
  purple: "bg-purple-500",
};

/** A small colored dot for a stage (decorative). */
export function StageDot({ color, className }: { color: OptionColor; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn("inline-block size-2.5 shrink-0 rounded-full", DOT_CLASSES[color], className)}
    />
  );
}

/** A stage name as a colored badge; won and lost stages say so. */
export function StageBadge({
  stage,
  className,
}: {
  stage: { name: string; color: OptionColor; kind: StageKind | null };
  className?: string;
}) {
  const t = useT(dealMessages);
  return (
    <Badge variant="outline" className={cn("border-transparent", optionColorClass(stage.color), className)}>
      {stage.name}
      {stage.kind &&
      stage.kind !== "open" &&
      stage.name.toLowerCase() !== t(`kind_${stage.kind}`).toLowerCase() ? (
        <span className="opacity-75">· {t(`kind_${stage.kind}`)}</span>
      ) : null}
    </Badge>
  );
}
