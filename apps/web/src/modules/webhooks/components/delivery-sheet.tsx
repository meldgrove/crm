import type { ReactNode } from "react";
import { RotateCw } from "lucide-react";
import { toast } from "sonner";
import { ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Spinner } from "@/components/ui/spinner";
import { useFormatter } from "@/hooks/use-me";
import { errorMessage } from "@/lib/api";
import { useT } from "@/i18n";
import { useDelivery, useRedeliver } from "../api";
import { messages } from "../messages";
import { DeliveryStatusBadge, TopicLabel } from "./labels";

function Item({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-0.5">
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className="text-sm break-words">{children}</dd>
    </div>
  );
}

function Pre({ label, children }: { label: string; children: string }) {
  return (
    <section className="grid min-w-0 gap-1.5">
      <h3 className="text-sm font-medium">{label}</h3>
      <pre
        className="bg-muted max-h-80 overflow-auto rounded-md p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap break-all"
        tabIndex={0}
      >
        {children}
      </pre>
    </section>
  );
}

/** One delivery: status, times, the payload and the receiver's response; send it again. */
export function DeliverySheet(props: { deliveryId: string | undefined; onClose: () => void }) {
  const t = useT(messages);
  const format = useFormatter();
  const delivery = useDelivery(props.deliveryId);
  const redeliver = useRedeliver();

  const send = async () => {
    if (!props.deliveryId) return;
    try {
      await redeliver.mutateAsync(props.deliveryId);
      toast.success(t("redelivered"));
      await delivery.refetch();
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };

  const data = delivery.data;
  return (
    <Sheet open={Boolean(props.deliveryId)} onOpenChange={(open) => !open && props.onClose()}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-xl">
        <SheetHeader>
          <SheetTitle>{t("deliveryTitle")}</SheetTitle>
          <SheetDescription>{data ? <TopicLabel topic={data.topic} /> : null}</SheetDescription>
        </SheetHeader>
        <div className="grid gap-5 px-4">
          {delivery.isPending ? (
            <LoadingState />
          ) : delivery.isError ? (
            <ErrorState error={delivery.error} onRetry={() => void delivery.refetch()} />
          ) : (
            <>
              <dl className="grid grid-cols-2 gap-3">
                <Item label={t("status")}>
                  <DeliveryStatusBadge status={data!.status} />
                </Item>
                <Item label={t("response")}>
                  {data!.responseStatus !== null ? `HTTP ${data!.responseStatus}` : t("noResponse")}
                </Item>
                <Item label={t("time")}>{format.dateTime(data!.createdAt)}</Item>
                <Item label={t("lastAttempt")}>{format.dateTime(data!.updatedAt)}</Item>
                <Item label={t("attempts")}>{format.number(data!.attempts)}</Item>
                {data!.deliveredAt ? (
                  <Item label={t("deliveredAt")}>{format.dateTime(data!.deliveredAt)}</Item>
                ) : null}
                {data!.nextAttemptAt ? (
                  <Item label={t("nextAttempt")}>{format.dateTime(data!.nextAttemptAt)}</Item>
                ) : null}
                <div className="col-span-2">
                  <Item label={t("eventId")}>
                    <code className="font-mono text-xs">{data!.eventId}</code>
                  </Item>
                </div>
                {data!.lastError ? (
                  <div className="col-span-2">
                    <Item label={t("error")}>
                      <span className="text-destructive">{data!.lastError}</span>
                    </Item>
                  </div>
                ) : null}
              </dl>
              <Pre label={t("payload")}>{JSON.stringify(data!.payload, null, 2)}</Pre>
              <Pre label={t("responseBody")}>{data!.responseBody || t("emptyBody")}</Pre>
            </>
          )}
        </div>
        <SheetFooter className="gap-2">
          <p className="text-muted-foreground text-xs">{t("redeliverHint")}</p>
          <Button type="button" onClick={() => void send()} disabled={!data || redeliver.isPending}>
            {redeliver.isPending ? <Spinner /> : <RotateCw />}
            {t("redeliver")}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
