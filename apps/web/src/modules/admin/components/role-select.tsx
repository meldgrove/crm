import { ROLES, type Role } from "@crm/shared/roles";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@meldgrove/ui/select";
import { useT } from "@/i18n";
import { roleMessages } from "../role-messages";

/** A role picker with a short explanation of each role. */
export function RoleSelect(props: {
  id: string;
  value: Role;
  onChange: (role: Role) => void;
  disabled?: boolean;
  invalid?: boolean;
  describedBy?: string;
}) {
  const t = useT(roleMessages);
  return (
    <Select
      value={props.value}
      onValueChange={(value) => props.onChange(value as Role)}
      disabled={props.disabled}
    >
      <SelectTrigger
        id={props.id}
        className="w-full"
        aria-invalid={props.invalid}
        aria-describedby={props.describedBy}
      >
        <SelectValue>{t(props.value)}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        {ROLES.filter((role) => role !== "superadmin").map((role) => (
          <SelectItem key={role} value={role} textValue={t(role)}>
            <div className="grid gap-0.5 py-0.5">
              <span>{t(role)}</span>
              <span className="text-muted-foreground text-xs whitespace-normal">{t(`${role}Text`)}</span>
            </div>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
