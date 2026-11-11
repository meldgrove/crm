import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { Building2, Mail, User, X } from "lucide-react";
import { toast } from "sonner";
import type { Meeting } from "@crm/shared/api/meetings";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import { RecordPicker } from "@/components/records/pickers";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { ApiError, api, errorMessage } from "@/lib/api";
import { meetingKeys } from "./api";
import { meetingMessages } from "./messages";

export type LinkKind = "participants" | "organizations";

export type LinkItem = { id: string; label: string; email?: string | null };

const CONFIG = {
  participants: {
    entityType: "contact",
    path: "contacts",
    body: (ids: string[], version: number) => ({ contactIds: ids, version }),
    icon: User,
  },
  organizations: {
    entityType: "organization",
    path: "organizations",
    body: (ids: string[], version: number) => ({ organizationIds: ids, version }),
    icon: Building2,
  },
} as const;

export type MeetingLinkEditorProps = {
  meetingId: string;
  /** The meeting's version; sent with every change. */
  version: number;
  kind: LinkKind;
  /** The linked records the person can see. */
  items: LinkItem[];
  canWrite: boolean;
};

/**
 * The participants (contacts) or organizations of a meeting: a list with
 * links to the records, a remove button per entry and a search to add one.
 * Each change replaces the visible links (`PUT /meetings/{id}/<kind>`).
 */
export function MeetingLinkEditor({ meetingId, version, kind, items, canWrite }: MeetingLinkEditorProps) {
  const t = useT(meetingMessages);
  const tc = useT(common);
  const queryClient = useQueryClient();
  const [pending, setPending] = useState(false);
  const config = CONFIG[kind];
  const Icon = config.icon;
  const title = kind === "participants" ? t("participants") : t("organizations");

  const save = async (ids: string[]) => {
    setPending(true);
    try {
      const meeting = await api.put<Meeting>(`/meetings/${meetingId}/${kind}`, config.body(ids, version));
      queryClient.setQueryData(meetingKeys.detail(meetingId), meeting);
      void queryClient.invalidateQueries({ queryKey: meetingKeys.all });
      toast.success(kind === "participants" ? t("participantsSaved") : t("organizationsSaved"));
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        toast.error(t("conflict"));
        void queryClient.invalidateQueries({ queryKey: meetingKeys.detail(meetingId) });
      } else {
        toast.error(errorMessage(error));
      }
    } finally {
      setPending(false);
    }
  };

  const ids = items.map((item) => item.id);
  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-2">
        <CardTitle className="flex items-center gap-2">
          {title}
          <Badge variant="secondary">{items.length}</Badge>
        </CardTitle>
        {pending ? <Spinner aria-label={tc("saving")} /> : null}
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {items.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            {kind === "participants" ? t("noParticipants") : t("noOrganizations")}
          </p>
        ) : (
          <ul className="flex flex-col gap-2" aria-label={title}>
            {items.map((item) => (
              <li key={item.id} className="flex min-w-0 items-center gap-2">
                <Icon className="text-muted-foreground size-4 shrink-0" aria-hidden />
                <div className="flex min-w-0 flex-1 flex-col">
                  <Link
                    to={`/${config.path}/${item.id}`}
                    className="truncate text-sm font-medium hover:underline"
                  >
                    {item.label}
                  </Link>
                  {kind === "participants" ? (
                    <span className="text-muted-foreground flex min-w-0 items-center gap-1 text-xs">
                      <Mail className="size-3 shrink-0" aria-hidden />
                      <span className="truncate">{item.email ?? t("noEmail")}</span>
                    </span>
                  ) : null}
                </div>
                {canWrite ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    disabled={pending}
                    aria-label={t("removeLink", { name: item.label })}
                    onClick={() => void save(ids.filter((id) => id !== item.id))}
                  >
                    <X />
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {canWrite ? (
          <RecordPicker
            entityType={config.entityType}
            excludeIds={ids}
            value={null}
            disabled={pending}
            aria-label={kind === "participants" ? t("addParticipant") : t("addOrganization")}
            placeholder={kind === "participants" ? t("addParticipant") : t("addOrganization")}
            onChange={(ref) => {
              if (ref && !ids.includes(ref.id)) void save([...ids, ref.id]);
            }}
          />
        ) : null}
      </CardContent>
    </Card>
  );
}
