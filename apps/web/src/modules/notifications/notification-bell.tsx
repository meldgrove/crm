import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { Bell, BellOff, Check, CheckCheck } from "lucide-react";
import { toast } from "sonner";
import { NOTIFICATION_TYPES, type Notification } from "@crm/shared/api/notifications";
import { Button } from "@meldgrove/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@meldgrove/ui/popover";
import { Spinner } from "@meldgrove/ui/spinner";
import { EmptyState, ErrorState, LoadingState } from "@meldgrove/ui/states";
import { useFormatter } from "@/hooks/use-me";
import { errorMessage } from "@/lib/api";
import { cn } from "@meldgrove/ui/utils";
import { useT } from "@/i18n";
import { entityPath } from "@/modules/activities/lib/entity-links";
import { messages } from "./messages";
import { useMarkRead, useNotifications, useUnreadCount } from "./api";

function NotificationItem(props: { notification: Notification; onOpen: () => void; onMarkRead: () => void }) {
  const { notification } = props;
  const t = useT(messages);
  const formatter = useFormatter();
  const unread = notification.readAt === null;
  const operations = notification.type.startsWith("operations_");
  const href = operations
    ? "/admin/status"
    : notification.entity
      ? entityPath(notification.entity.type, notification.entity.id)
      : null;
  const kind = (NOTIFICATION_TYPES as readonly string[]).includes(notification.type)
    ? t(`type_${notification.type as (typeof NOTIFICATION_TYPES)[number]}`)
    : null;
  const content = (
    <>
      {kind ? <span className="text-muted-foreground block text-xs">{kind}</span> : null}
      <span className="block text-sm font-medium break-words">
        {operations ? t("status") : notification.title}
      </span>
      {notification.body ? (
        <span className="text-muted-foreground block text-sm break-words">{notification.body}</span>
      ) : null}
      <time
        className="text-muted-foreground block text-xs"
        dateTime={notification.createdAt}
        title={formatter.dateTime(notification.createdAt)}
      >
        {formatter.relative(notification.createdAt)}
      </time>
      {unread ? <span className="sr-only">{t("unread")}</span> : null}
    </>
  );
  return (
    <li className={cn("flex items-start gap-2 px-3 py-2.5", unread && "bg-accent/50")}>
      <span
        className={cn("mt-1.5 size-2 shrink-0 rounded-full", unread ? "bg-primary" : "bg-transparent")}
        aria-hidden
      />
      {href ? (
        <Link
          to={href}
          onClick={props.onOpen}
          className="focus-visible:ring-ring/50 min-w-0 flex-1 rounded-sm outline-none hover:underline focus-visible:ring-[3px]"
        >
          {content}
        </Link>
      ) : (
        <div className="min-w-0 flex-1">{content}</div>
      )}
      {unread ? (
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={t("markRead")}
          title={t("markRead")}
          onClick={props.onMarkRead}
        >
          <Check />
        </Button>
      ) : null}
    </li>
  );
}

/**
 * The notifications button in the header: a badge with the unread count
 * (checked every minute while the tab is visible) and a list of the latest
 * notifications. Opening one marks it read; "Mark all as read" clears the rest.
 */
export function NotificationBell() {
  const t = useT(messages);
  const [open, setOpen] = useState(false);
  const count = useUnreadCount();
  const list = useNotifications(open);
  const markRead = useMarkRead();
  const unread = count.data?.unreadCount ?? 0;
  const items = list.data?.pages.flatMap((page) => page.items) ?? [];
  const onError = (error: unknown) => toast.error(errorMessage(error));

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="relative"
          aria-label={unread > 0 ? t("bellUnread", { count: unread }) : t("notifications")}
        >
          <Bell />
          {unread > 0 ? (
            <span
              className="bg-destructive absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] leading-none font-semibold text-white"
              aria-hidden
            >
              {unread > 99 ? "99+" : unread}
            </span>
          ) : null}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[min(24rem,calc(100vw-1.5rem))] p-0">
        <div className="flex items-center justify-between gap-2 border-b px-3 py-2">
          <h2 className="text-sm font-semibold">{t("notifications")}</h2>
          <Button
            variant="ghost"
            size="sm"
            disabled={unread === 0 || markRead.isPending}
            onClick={() => markRead.mutate({ all: true }, { onError })}
          >
            <CheckCheck />
            {t("markAllRead")}
          </Button>
        </div>
        <div className="max-h-[min(28rem,70vh)] overflow-y-auto">
          {list.isPending ? (
            <LoadingState />
          ) : list.isError ? (
            <ErrorState error={list.error} onRetry={() => void list.refetch()} />
          ) : items.length === 0 ? (
            <EmptyState icon={<BellOff />} title={t("empty")} description={t("emptyText")} />
          ) : (
            <ul className="divide-y" aria-label={t("notifications")}>
              {items.map((notification) => (
                <NotificationItem
                  key={notification.id}
                  notification={notification}
                  onOpen={() => {
                    if (!notification.readAt) markRead.mutate({ ids: [notification.id] }, { onError });
                    setOpen(false);
                  }}
                  onMarkRead={() => markRead.mutate({ ids: [notification.id] }, { onError })}
                />
              ))}
            </ul>
          )}
          {list.hasNextPage ? (
            <div className="border-t p-2">
              <Button
                variant="ghost"
                size="sm"
                className="w-full"
                disabled={list.isFetchingNextPage}
                onClick={() => void list.fetchNextPage()}
              >
                {list.isFetchingNextPage ? <Spinner /> : null}
                {t("loadMore")}
              </Button>
            </div>
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}
