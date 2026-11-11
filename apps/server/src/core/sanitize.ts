import sanitizeHtml from "sanitize-html";
import { convert } from "html-to-text";

/**
 * HTML sanitizing for everything people write or receive:
 *
 * - `sanitizeRichText`: the rich-text subset of the editor (templates, email
 *   bodies, notes, event descriptions). Links: http, https and mailto; images:
 *   https only (no data: URLs, which bloat mail and are blocked by many
 *   clients). A link whose whole target is a merge field (`{{unsubscribe.url}}`)
 *   is kept, so it can be filled in when the message is sent.
 * - `sanitizeEmailHtml`: received mail for display. Keeps layout (tables,
 *   inline styles from a safe list) but drops scripts, style sheets, forms,
 *   frames and anything that can escape its box; remote images optional.
 * - `htmlToText`: the plain-text version of an HTML body.
 */

const MERGE_FIELD_ONLY = /^\{\{[^{}]{1,100}\}\}$/;
const SAFE_LINK = /^(https?:\/\/|mailto:)/i;

function cleanLink(attribs: Record<string, string>): Record<string, string> {
  const href = (attribs.href ?? "").trim();
  const result: Record<string, string> = {};
  if (href && (SAFE_LINK.test(href) || MERGE_FIELD_ONLY.test(href))) result.href = href;
  if (attribs.title) result.title = attribs.title;
  if (result.href && !result.href.toLowerCase().startsWith("mailto:")) {
    result.target = "_blank";
    result.rel = "noopener noreferrer";
  }
  return result;
}

const RICH_TEXT_OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: [
    "p",
    "br",
    "strong",
    "em",
    "u",
    "s",
    "a",
    "ul",
    "ol",
    "li",
    "h2",
    "h3",
    "h4",
    "blockquote",
    "img",
    "hr",
    "table",
    "thead",
    "tbody",
    "tr",
    "th",
    "td",
    "code",
  ],
  allowedAttributes: {
    a: ["href", "title", "target", "rel"],
    img: ["src", "alt", "title", "width", "height"],
    ol: ["start"],
    th: ["colspan", "rowspan"],
    td: ["colspan", "rowspan"],
  },
  allowedSchemes: ["http", "https", "mailto"],
  allowedSchemesByTag: { img: ["https"] },
  allowProtocolRelative: false,
  disallowedTagsMode: "discard",
  transformTags: {
    b: "strong",
    i: "em",
    strike: "s",
    del: "s",
    h1: "h2",
    h5: "h4",
    h6: "h4",
    div: "p",
    a: (_tag, attribs) => ({ tagName: "a", attribs: cleanLink(attribs) }),
  },
  exclusiveFilter: (frame) => frame.tag === "img" && !frame.attribs.src,
};

/** The editor's rich-text subset. Safe to store and to render in the app and in emails. */
export function sanitizeRichText(html: string): string {
  return sanitizeHtml(html, RICH_TEXT_OPTIONS).trim();
}

/** Characters and functions a CSS value of received mail may not contain. */
const SAFE_STYLE_VALUE =
  /^(?!.*(?:url|expression|image-set|image|element|var|env|attr)\s*\()(?!.*[\\<>@{}]).{0,200}$/i;
const STYLE_PROPERTIES = [
  "color",
  "background-color",
  "font-size",
  "font-weight",
  "font-style",
  "font-family",
  "font-variant",
  "text-align",
  "text-decoration",
  "text-transform",
  "text-indent",
  "letter-spacing",
  "line-height",
  "white-space",
  "word-break",
  "vertical-align",
  "margin",
  "margin-top",
  "margin-right",
  "margin-bottom",
  "margin-left",
  "padding",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "border",
  "border-top",
  "border-right",
  "border-bottom",
  "border-left",
  "border-color",
  "border-style",
  "border-width",
  "border-collapse",
  "border-spacing",
  "border-radius",
  "width",
  "max-width",
  "min-width",
  "height",
  "max-height",
  "min-height",
  "list-style-type",
];
const DISPLAY_VALUES = /^(block|inline|inline-block|none|table|table-row|table-cell|list-item)$/i;

const SAFE_DATA_IMAGE = /^data:image\/(png|jpeg|gif|webp);base64,[a-z0-9+/=\s]+$/i;
const REMOTE_IMAGE = /^https?:\/\//i;

export type EmailHtmlOptions = {
  /** Keep http(s) images. Off: remote images become their alt text, so opening a message loads nothing. */
  remoteImages?: boolean;
};

function emailHtmlOptions(options: EmailHtmlOptions): sanitizeHtml.IOptions {
  return {
    allowedTags: [
      ...sanitizeHtml.defaults.allowedTags.filter((tag) => tag !== "style"),
      "img",
      "font",
      "center",
      "span",
      "div",
      "h1",
      "h5",
      "h6",
      "small",
      "big",
      "u",
      "s",
      "strike",
    ],
    allowedAttributes: {
      "*": [
        "style",
        "align",
        "valign",
        "width",
        "height",
        "bgcolor",
        "border",
        "cellpadding",
        "cellspacing",
        "colspan",
        "rowspan",
        "dir",
        "lang",
        "title",
      ],
      a: ["href", "name", "target", "rel"],
      img: ["src", "alt"],
      font: ["color", "face", "size"],
      ol: ["start", "type"],
    },
    allowedStyles: {
      "*": {
        ...Object.fromEntries(STYLE_PROPERTIES.map((property) => [property, [SAFE_STYLE_VALUE]])),
        display: [DISPLAY_VALUES],
      },
    },
    allowedSchemes: ["http", "https", "mailto", "tel"],
    allowedSchemesByTag: { img: ["http", "https", "data"] },
    allowProtocolRelative: false,
    disallowedTagsMode: "discard",
    // Content of these is dropped entirely, not kept as text.
    nonTextTags: [
      "script",
      "style",
      "textarea",
      "option",
      "noscript",
      "title",
      "head",
      "template",
      "svg",
      "math",
    ],
    transformTags: {
      a: (_tag, attribs) => {
        const href = (attribs.href ?? "").trim();
        const result: Record<string, string> = {};
        if (/^(https?:\/\/|mailto:|tel:)/i.test(href)) result.href = href;
        if (attribs.title) result.title = attribs.title;
        if (result.href && /^https?:/i.test(result.href)) {
          result.target = "_blank";
          result.rel = "noopener noreferrer";
        }
        return { tagName: "a", attribs: result };
      },
      img: (_tag, attribs) => {
        const src = (attribs.src ?? "").trim();
        const alt = attribs.alt ?? "";
        const keep = SAFE_DATA_IMAGE.test(src) || (REMOTE_IMAGE.test(src) && options.remoteImages === true);
        if (!keep) return { tagName: "span", attribs: {}, text: alt };
        return { tagName: "img", attribs: { ...attribs, src } };
      },
    },
  };
}

/** Received mail, safe to show inside the app (in a sandboxed frame). */
export function sanitizeEmailHtml(html: string, options: EmailHtmlOptions = {}): string {
  return sanitizeHtml(html, emailHtmlOptions(options)).trim();
}

/** True when the HTML loads images from other servers (tracking pixels included). */
export function hasRemoteImages(html: string): boolean {
  return /<img\b[^>]*\bsrc\s*=\s*["']?\s*https?:/i.test(html);
}

/** Plain text of an HTML body: links as `text [url]`, images left out. */
export function htmlToText(html: string, options: { wordwrap?: number | false } = {}): string {
  return convert(html, {
    wordwrap: options.wordwrap ?? false,
    selectors: [
      { selector: "a", options: { hideLinkHrefIfSameAsText: true, linkBrackets: ["[", "]"] } },
      { selector: "img", format: "skip" },
      { selector: "h1", options: { uppercase: false } },
      { selector: "h2", options: { uppercase: false } },
      { selector: "h3", options: { uppercase: false } },
      { selector: "h4", options: { uppercase: false } },
      { selector: "h5", options: { uppercase: false } },
      { selector: "h6", options: { uppercase: false } },
      { selector: "table", format: "dataTable" },
    ],
  }).trim();
}
