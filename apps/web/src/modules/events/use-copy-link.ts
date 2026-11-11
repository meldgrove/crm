import { toast } from "sonner";
import { useT } from "@/i18n";
import { eventMessages } from "./messages";

/** Copies a link to the clipboard and says so. */
export function useCopyLink() {
  const t = useT(eventMessages);
  return async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      toast.success(t("linkCopied"));
    } catch {
      toast.error(url);
    }
  };
}
