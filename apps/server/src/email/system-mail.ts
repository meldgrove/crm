import { escapeHtml } from "../core/html";

export type SystemMail = {
  /** First line, also used as the HTML heading. */
  heading: string;
  paragraphs: string[];
  action?: { label: string; url: string };
  /** Small print below the action, e.g. when the link expires. */
  footer?: string;
  brandColor?: string;
  organizationName: string;
};

/** A simple, accessible HTML and text email for account and confirmation messages. */
export function renderSystemMail(mail: SystemMail): { html: string; text: string } {
  const color = mail.brandColor ?? "#2563eb";
  const paragraphs = mail.paragraphs.map((p) => `<p style="margin:0 0 16px">${escapeHtml(p)}</p>`).join("");
  const action = mail.action
    ? `<p style="margin:24px 0"><a href="${escapeHtml(mail.action.url)}" style="background:${color};color:#ffffff;padding:12px 20px;border-radius:6px;text-decoration:none;display:inline-block;font-weight:600">${escapeHtml(mail.action.label)}</a></p>
<p style="margin:0 0 16px;font-size:13px;color:#555">${escapeHtml(mail.action.url)}</p>`
    : "";
  const footer = mail.footer
    ? `<p style="margin:16px 0 0;font-size:13px;color:#555">${escapeHtml(mail.footer)}</p>`
    : "";
  const html = `<!doctype html><html><body style="margin:0;padding:24px;background:#f4f4f5;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#18181b">
<div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:8px;padding:32px">
<h1 style="font-size:20px;margin:0 0 16px">${escapeHtml(mail.heading)}</h1>${paragraphs}${action}${footer}
<p style="margin:32px 0 0;font-size:12px;color:#71717a">${escapeHtml(mail.organizationName)}</p>
</div></body></html>`;
  const text = [
    mail.heading,
    "",
    ...mail.paragraphs.flatMap((p) => [p, ""]),
    ...(mail.action ? [`${mail.action.label}: ${mail.action.url}`, ""] : []),
    ...(mail.footer ? [mail.footer, ""] : []),
    mail.organizationName,
  ].join("\n");
  return { html, text };
}
