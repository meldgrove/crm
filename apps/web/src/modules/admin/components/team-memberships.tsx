import type { MembershipInput } from "@crm/shared/api/users";
import type { Team } from "@crm/shared/api/teams";
import { Checkbox } from "@/components/ui/checkbox";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { useT } from "@/i18n";
import { usersMessages } from "../messages";
import { TeamDot } from "./team-dot";

/** Choose active teams and whether the person leads each. */
export function TeamMemberships(props: {
  teams: Team[];
  value: MembershipInput[];
  onChange: (value: MembershipInput[]) => void;
  idPrefix: string;
  disabled?: boolean;
}) {
  const t = useT(usersMessages);
  const active = props.teams.filter((team) => !team.archived);
  if (active.length === 0) return <p className="text-muted-foreground text-sm">{t("noTeamsAvailable")}</p>;
  const selected = new Map(props.value.map((membership) => [membership.id, membership]));
  const toggle = (id: string, on: boolean) =>
    props.onChange(
      on ? [...props.value, { id, lead: false }] : props.value.filter((membership) => membership.id !== id),
    );
  const setLead = (id: string, lead: boolean) =>
    props.onChange(
      props.value.map((membership) => (membership.id === id ? { ...membership, lead } : membership)),
    );
  return (
    <ul className="divide-y rounded-md border">
      {active.map((team) => {
        const membership = selected.get(team.id);
        const checkboxId = `${props.idPrefix}-team-${team.id}`;
        const leadId = `${props.idPrefix}-lead-${team.id}`;
        return (
          <li key={team.id} className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
            <Checkbox
              id={checkboxId}
              checked={Boolean(membership)}
              disabled={props.disabled}
              onCheckedChange={(value) => toggle(team.id, value === true)}
            />
            <Label htmlFor={checkboxId} className="min-w-0 flex-1 font-normal">
              <TeamDot color={team.color} />
              <span className="truncate">{team.name}</span>
            </Label>
            {membership ? (
              <div className="flex items-center gap-2">
                <Switch
                  id={leadId}
                  checked={Boolean(membership.lead)}
                  disabled={props.disabled}
                  onCheckedChange={(value) => setLead(team.id, value)}
                />
                <Label htmlFor={leadId} className="text-muted-foreground text-sm font-normal">
                  {t("lead")}
                </Label>
              </div>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
