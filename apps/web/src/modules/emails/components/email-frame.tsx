import { useCallback, useMemo, useRef, useState } from "react";
import { cn } from "@meldgrove/ui/utils";

const FRAME_STYLE = `html,body{margin:0;padding:0;background:#fff;color:#18181b}
body{padding:16px;font:14px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;overflow-wrap:anywhere}
img{max-width:100%;height:auto}table{max-width:100%}a{color:#2563eb}
blockquote{margin:0 0 0 8px;padding-left:12px;border-left:2px solid #d4d4d8;color:#52525b}`;

/**
 * Shows the HTML of an email (sanitized by the server) in a sandboxed frame:
 * no scripts run, its styles cannot reach the app, links open in a new tab
 * and no referrer is sent. The frame grows with its content.
 */
export function EmailFrame(props: { html: string; title: string; className?: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(160);
  const srcDoc = useMemo(
    () =>
      `<!doctype html><html><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><base target="_blank"><style>${FRAME_STYLE}</style></head><body>${props.html}</body></html>`,
    [props.html],
  );
  const measure = useCallback(() => {
    const document = frame.current?.contentDocument;
    if (!document?.documentElement) return;
    setHeight(Math.min(Math.max(document.documentElement.scrollHeight, 60), 6000));
  }, []);
  const onLoad = useCallback(() => {
    measure();
    for (const image of frame.current?.contentDocument?.images ?? []) {
      if (!image.complete) image.addEventListener("load", measure, { once: true });
    }
  }, [measure]);
  return (
    <iframe
      ref={frame}
      title={props.title}
      // Security: no allow-scripts, so no JavaScript can execute inside the
      // frame (the server also sanitizes the HTML with sanitizeEmailHtml, which
      // strips script/style/iframe/event handlers). allow-same-origin is safe
      // under that condition: it only lets the parent measure the frame's height
      // via contentDocument — the frame's content cannot run code to abuse it.
      // allow-popups lets <base target="_blank"> links open normally.
      sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
      referrerPolicy="no-referrer"
      srcDoc={srcDoc}
      onLoad={onLoad}
      style={{ height }}
      className={cn("w-full rounded-md border bg-white", props.className)}
    />
  );
}
