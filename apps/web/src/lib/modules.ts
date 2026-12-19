import type { ModuleName } from "@crm/shared/api/modules";
import type { Me } from "@crm/shared/api/me";
import { roleAtLeast } from "@crm/shared/roles";
import { useMe } from "@/hooks/use-me";

export function useModuleEnabled(name: ModuleName) {
  return useMe().modules?.[name] ?? true;
}

// Direct links and sidebar items use the same rules. Segments always stand alone.
export function pageEnabled(me: Me, path: string) {
  if (/^\/(?:deals|admin\/pipelines)(?:\/|$)/.test(path)) return me.modules?.deals !== false;
  if (/^\/mailings(?:\/|$)/.test(path)) return me.modules?.mailings !== false;
  if (/^\/events(?:\/|$)/.test(path))
    return me.modules?.events !== false && roleAtLeast(me.user.role, "member");
  return true;
}
