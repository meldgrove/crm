import { cn } from "@meldgrove/ui/utils";

const COLORS: Record<string, string> = {
  gray: "bg-zinc-400",
  blue: "bg-blue-500",
  green: "bg-emerald-500",
  amber: "bg-amber-500",
  red: "bg-red-500",
  purple: "bg-violet-500",
  pink: "bg-pink-500",
  teal: "bg-teal-500",
};

/** The color mark of a team (decorative). */
export function TeamDot({ color, className }: { color: string | null; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-block size-2.5 shrink-0 rounded-full",
        COLORS[color ?? ""] ?? "border-muted-foreground/40 border",
        className,
      )}
    />
  );
}
