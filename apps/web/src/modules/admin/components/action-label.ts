import { useT } from "@/i18n";
import { actionMessages } from "../messages";

/** The readable name of an audit action, or the action key for unknown actions. */
export function useActionLabel() {
  const t = useT(actionMessages);
  return (action: string) =>
    Object.hasOwn(actionMessages.en, action) ? t(action as keyof typeof actionMessages.en) : action;
}
