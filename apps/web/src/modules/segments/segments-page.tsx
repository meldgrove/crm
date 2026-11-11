import { Link, useNavigate } from "@tanstack/react-router";
import { Filter, ListChecks, Plus } from "lucide-react";
import { SEGMENT_TYPES, type Segment, type SegmentType } from "@crm/shared/api/segments";
import { Page, PageHeader } from "@/components/layout/page";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useFormatter, useHasRole } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { useSegments } from "./api";
import { Pager, SearchBox } from "./components/pager";
import { segmentMessages } from "./messages";

export type SegmentsSearch = { q?: string; type?: SegmentType; page?: number };

const PAGE_SIZE = 50;

export function SegmentTypeBadge({ type }: { type: SegmentType }) {
  const t = useT(segmentMessages);
  return (
    <Badge variant={type === "dynamic" ? "secondary" : "outline"}>
      {type === "dynamic" ? <Filter /> : <ListChecks />}
      {t(`type_${type}`)}
    </Badge>
  );
}

function SegmentRow({ segment }: { segment: Segment }) {
  const t = useT(segmentMessages);
  const format = useFormatter();
  return (
    <li>
      <Link
        to="/segments/$id"
        params={{ id: segment.id }}
        className="hover:bg-muted/50 focus-visible:ring-ring/50 flex flex-col gap-1 px-4 py-3 outline-none focus-visible:ring-[3px] sm:flex-row sm:items-center sm:gap-4"
      >
        <span className="grid min-w-0 flex-1 gap-0.5">
          <span className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="truncate font-medium">{segment.name}</span>
            <SegmentTypeBadge type={segment.type} />
          </span>
          {segment.description ? (
            <span className="text-muted-foreground line-clamp-1 text-sm">{segment.description}</span>
          ) : null}
        </span>
        <span className="text-muted-foreground flex shrink-0 flex-wrap gap-x-4 gap-y-0.5 text-sm">
          <span>
            {segment.memberCount === 1
              ? t("memberCountOne")
              : t("memberCount", { count: format.number(segment.memberCount) })}
          </span>
          {segment.owner ? <span>{segment.owner.label}</span> : null}
          <time dateTime={segment.updatedAt} title={format.dateTime(segment.updatedAt)}>
            {format.date(segment.updatedAt)}
          </time>
        </span>
      </Link>
    </li>
  );
}

/** /segments: the segments you can read, with search and a type filter. */
export function SegmentsPage({ search }: { search: SegmentsSearch }) {
  const t = useT(segmentMessages);
  const navigate = useNavigate({ from: "/segments" });
  const canCreate = useHasRole("member");
  const page = search.page ?? 1;
  const segments = useSegments({ q: search.q, type: search.type, page, pageSize: PAGE_SIZE });
  const update = (patch: Partial<SegmentsSearch>) =>
    void navigate({
      search: (previous: SegmentsSearch) => ({ ...previous, page: undefined, ...patch }),
      replace: true,
    });
  const newButton = canCreate ? (
    <Button asChild>
      <Link to="/segments/new">
        <Plus />
        {t("newSegment")}
      </Link>
    </Button>
  ) : null;

  return (
    <Page>
      <PageHeader title={t("title")} description={t("description")} actions={newButton} />
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <SearchBox
          value={search.q ?? ""}
          placeholder={t("searchPlaceholder")}
          onSearch={(q) => update({ q: q || undefined })}
        />
        <Select
          value={search.type ?? "all"}
          onValueChange={(value) =>
            update({ type: value === "static" || value === "dynamic" ? value : undefined })
          }
        >
          <SelectTrigger className="w-full sm:w-44" aria-label={t("typeFilter")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{t("allTypes")}</SelectItem>
            {SEGMENT_TYPES.map((type) => (
              <SelectItem key={type} value={type}>
                {t(`type_${type}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {segments.isPending ? (
        <LoadingState />
      ) : segments.isError ? (
        <ErrorState error={segments.error} onRetry={() => void segments.refetch()} />
      ) : segments.data.items.length === 0 ? (
        <EmptyState
          icon={<Filter />}
          title={search.q || search.type ? t("noMatches") : t("emptyTitle")}
          description={search.q || search.type ? undefined : t("emptyText")}
          action={search.q || search.type ? undefined : newButton}
        />
      ) : (
        <>
          <ul className="divide-y rounded-md border">
            {segments.data.items.map((segment) => (
              <SegmentRow key={segment.id} segment={segment} />
            ))}
          </ul>
          <Pager
            page={page}
            pageSize={PAGE_SIZE}
            total={segments.data.total}
            onPage={(next) =>
              void navigate({
                search: (previous: SegmentsSearch) => ({ ...previous, page: next > 1 ? next : undefined }),
              })
            }
          />
        </>
      )}
    </Page>
  );
}
