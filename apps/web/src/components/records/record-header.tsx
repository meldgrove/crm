import { useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { ChevronLeft, MoreHorizontal, Pencil, Share2, Trash2 } from "lucide-react";
import type { ShareableType } from "@crm/shared/entities";
import { levelAtLeast, type AccessLevel } from "@crm/shared/roles";
import { Badge } from "@meldgrove/ui/badge";
import { Button } from "@meldgrove/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@meldgrove/ui/dropdown-menu";
import { Page } from "@/components/layout/page";
import { useHasRole } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { cn } from "@meldgrove/ui/utils";
import { ConfirmDialog } from "@meldgrove/ui/confirm-dialog";
import { ShareDialog } from "./share-dialog";
import { recordMessages } from "./messages";

export type RecordHeaderProps = {
  entityType: ShareableType;
  id: string;
  /** The record's name or title (also used in dialogs). */
  name: string;
  /** Heading content; default `name`. */
  title?: ReactNode;
  subtitle?: ReactNode;
  /** Badges beside the title (status, email status, …). */
  badges?: ReactNode;
  /** An avatar or icon before the title. */
  media?: ReactNode;
  /** A link back to the list. */
  back?: { to: string; label: string };
  access: AccessLevel;
  /** The edit page; shown to people who may change the record. */
  editTo?: string;
  /** Deletes the record (after confirmation); shown to people who may change it. */
  onDelete?: () => Promise<void>;
  /** More buttons before the standard actions. */
  actions?: ReactNode;
  /** More items in the "More actions" menu. */
  menuItems?: ReactNode;
};

/** The top of a record page: back link, title, badges and actions (edit, share, delete). */
export function RecordHeader(props: RecordHeaderProps) {
  const t = useT(recordMessages);
  const tc = useT(common);
  const isMember = useHasRole("member");
  const [dialog, setDialog] = useState<"share" | "delete" | null>(null);
  const writable = isMember && levelAtLeast(props.access, "write");

  return (
    <header className="flex flex-col gap-3">
      {props.back ? (
        <Link
          to={props.back.to}
          className="text-muted-foreground hover:text-foreground inline-flex w-fit items-center gap-1 text-sm"
        >
          <ChevronLeft className="size-4" />
          {props.back.label}
        </Link>
      ) : null}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 items-start gap-3">
          {props.media}
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="min-w-0 text-2xl font-semibold tracking-tight break-words">
                {props.title ?? props.name}
              </h1>
              {props.badges}
              {!writable ? (
                <Badge variant="outline" className="text-muted-foreground">
                  {t("readOnly")}
                </Badge>
              ) : null}
            </div>
            {props.subtitle ? <div className="text-muted-foreground text-sm">{props.subtitle}</div> : null}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {props.actions}
          {writable && props.editTo ? (
            <Button asChild variant="outline" size="sm">
              <Link to={props.editTo}>
                <Pencil />
                {tc("edit")}
              </Link>
            </Button>
          ) : null}
          {isMember ? (
            <Button type="button" variant="outline" size="sm" onClick={() => setDialog("share")}>
              <Share2 />
              {tc("share")}
            </Button>
          ) : null}
          {(writable && props.onDelete) || props.menuItems ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button type="button" variant="outline" size="icon-sm" aria-label={t("moreActions")}>
                  <MoreHorizontal />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {props.menuItems}
                {writable && props.onDelete ? (
                  <DropdownMenuItem variant="destructive" onSelect={() => setDialog("delete")}>
                    <Trash2 />
                    {tc("delete")}
                  </DropdownMenuItem>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </div>
      </div>
      <ShareDialog
        entityType={props.entityType}
        ids={[props.id]}
        name={props.name}
        open={dialog === "share"}
        onOpenChange={(open) => setDialog(open ? "share" : null)}
      />
      {props.onDelete ? (
        <ConfirmDialog
          open={dialog === "delete"}
          onOpenChange={(open) => setDialog(open ? "delete" : null)}
          title={t("deleteRecordTitle", { name: props.name })}
          description={t("deleteRecordText")}
          confirmLabel={tc("delete")}
          destructive
          onConfirm={props.onDelete}
        />
      ) : null}
    </header>
  );
}

/** A record page: header, main column and an optional side column. */
export function RecordDetailLayout({
  header,
  children,
  aside,
  className,
}: {
  header: ReactNode;
  children: ReactNode;
  aside?: ReactNode;
  className?: string;
}) {
  return (
    <Page className={className}>
      {header}
      <div className={cn("grid min-w-0 gap-6", aside && "lg:grid-cols-[minmax(0,1fr)_20rem]")}>
        <div className="flex min-w-0 flex-col gap-6">{children}</div>
        {aside ? <aside className="flex min-w-0 flex-col gap-6">{aside}</aside> : null}
      </div>
    </Page>
  );
}
