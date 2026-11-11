import { useMemo } from "react";

const BLOCKED = "script,style,iframe,frame,object,embed,link,meta,base,form,input,button,textarea,select";

/**
 * Removes active content from HTML for a preview: scripts, frames, forms,
 * event handlers and `javascript:` links. The server sanitizes again on save.
 */
export function sanitizePreview(html: string): string {
  const document = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
  for (const element of document.body.querySelectorAll(BLOCKED)) element.remove();
  for (const element of document.body.querySelectorAll("*")) {
    for (const attribute of [...element.attributes]) {
      const name = attribute.name.toLowerCase();
      const value = attribute.value.trim().toLowerCase();
      if (
        name.startsWith("on") ||
        ((name === "href" || name === "src") && /^(javascript|vbscript):/.test(value))
      ) {
        element.removeAttribute(attribute.name);
      }
    }
  }
  return document.body.innerHTML;
}

/** Renders HTML in a sandboxed frame (no scripts, no same-origin access). */
export function HtmlPreview(props: { html: string; title: string; className?: string }) {
  const srcDoc = useMemo(
    () =>
      `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:12px;font:14px system-ui,sans-serif;color:#18181b;background:#fff}img{max-width:100%}</style></head><body>${sanitizePreview(props.html)}</body></html>`,
    [props.html],
  );
  return (
    <iframe
      title={props.title}
      sandbox=""
      srcDoc={srcDoc}
      className={props.className ?? "h-40 w-full rounded-md border bg-white"}
    />
  );
}
