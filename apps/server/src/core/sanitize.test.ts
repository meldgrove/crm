import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { hasRemoteImages, htmlToText, sanitizeEmailHtml, sanitizeRichText } from "./sanitize";

describe("sanitizeRichText", () => {
  it("keeps the editor's formatting", () => {
    const html =
      '<h2>Title</h2><p><strong>bold</strong> <em>it</em> <u>u</u> <s>s</s></p><ul><li>a</li></ul><ol start="3"><li>b</li></ol><blockquote><p>q</p></blockquote><hr>';
    expect(sanitizeRichText(html)).toBe(
      '<h2>Title</h2><p><strong>bold</strong> <em>it</em> <u>u</u> <s>s</s></p><ul><li>a</li></ul><ol start="3"><li>b</li></ol><blockquote><p>q</p></blockquote><hr />',
    );
  });

  it("removes scripts, event handlers, styles and unknown tags", () => {
    const html =
      '<p onclick="x()" style="color:red">Hi<script>alert(1)</script></p><style>p{}</style><iframe src="https://example.org"></iframe><form><input></form>';
    expect(sanitizeRichText(html)).toBe("<p>Hi</p>");
  });

  it("maps legacy tags onto the subset", () => {
    expect(sanitizeRichText("<h1>A</h1><b>b</b><i>i</i><div>d</div><h6>x</h6>")).toBe(
      "<h2>A</h2><strong>b</strong><em>i</em><p>d</p><h4>x</h4>",
    );
  });

  it("allows only http, https and mailto links and adds rel and target", () => {
    expect(sanitizeRichText('<a href="https://example.org">x</a>')).toBe(
      '<a href="https://example.org" target="_blank" rel="noopener noreferrer">x</a>',
    );
    expect(sanitizeRichText('<a href="mailto:ada@example.org">x</a>')).toBe(
      '<a href="mailto:ada@example.org">x</a>',
    );
    expect(sanitizeRichText('<a href="javascript:alert(1)">x</a>')).toBe("<a>x</a>");
    expect(sanitizeRichText('<a href="jav&#x09;ascript:alert(1)">x</a>')).toBe("<a>x</a>");
    expect(sanitizeRichText('<a href="/admin">x</a>')).toBe("<a>x</a>");
    expect(sanitizeRichText('<a href="data:text/html,x">x</a>')).toBe("<a>x</a>");
  });

  it("keeps a link whose target is a merge field", () => {
    expect(sanitizeRichText('<a href="{{unsubscribe.url}}">Unsubscribe</a>')).toBe(
      '<a href="{{unsubscribe.url}}" target="_blank" rel="noopener noreferrer">Unsubscribe</a>',
    );
  });

  it("limits how many rows and columns a cell may span", () => {
    expect(
      sanitizeRichText(
        '<table><tr><td colspan="2" rowspan="3">a</td><td colspan="100000000">b</td><th rowspan="x">c</th></tr></table>',
      ),
    ).toBe('<table><tr><td colspan="2" rowspan="3">a</td><td colspan="1000">b</td><th>c</th></tr></table>');
  });

  it("keeps https images only", () => {
    expect(sanitizeRichText('<img src="https://example.org/a.png" alt="A" onerror="x()">')).toBe(
      '<img src="https://example.org/a.png" alt="A" />',
    );
    expect(sanitizeRichText('<p><img src="http://example.org/a.png"></p>')).toBe("<p></p>");
    expect(sanitizeRichText('<p><img src="data:image/png;base64,AAAA"></p>')).toBe("<p></p>");
  });
});

describe("sanitizeEmailHtml", () => {
  const mail = `<html><head><style>body{display:none}</style><title>T</title></head><body>
    <table width="600" cellpadding="0"><tr><td style="color:#333;background-color:#fff;position:fixed;background-image:url(https://track.example.org/x)">Hello</td></tr></table>
    <img src="https://track.example.org/pixel.gif" alt="logo">
    <img src="data:image/png;base64,iVBORw0KGgo=" alt="inline">
    <img src="cid:part1" alt="cid">
    <a href="https://example.org" onclick="steal()">link</a>
    <form action="https://evil.example"><input name="password"></form>
    <script>alert(1)</script><svg><script>alert(2)</script></svg></body></html>`;

  it("keeps layout and safe styles but drops what can escape", () => {
    const html = sanitizeEmailHtml(mail);
    expect(html).toContain('<table width="600" cellpadding="0">');
    expect(html).toContain('style="color:#333;background-color:#fff"');
    expect(html).not.toMatch(/position|url\(|<style|<script|<form|<input|onclick|display:none|alert/);
    expect(html).toContain(
      '<a href="https://example.org" target="_blank" rel="noopener noreferrer">link</a>',
    );
  });

  it("blocks remote images unless asked, keeps safe data images, drops cid images", () => {
    const blocked = sanitizeEmailHtml(mail);
    expect(blocked).not.toContain("track.example.org");
    expect(blocked).toContain("<span>logo</span>");
    expect(blocked).toContain('src="data:image/png;base64,iVBORw0KGgo="');
    expect(blocked).toContain("<span>cid</span>");
    expect(hasRemoteImages(blocked)).toBe(false);
    const shown = sanitizeEmailHtml(mail, { remoteImages: true });
    expect(shown).toContain('<img src="https://track.example.org/pixel.gif" alt="logo" />');
    expect(hasRemoteImages(shown)).toBe(true);
  });

  it("looks for remote images in linear time", () => {
    const html = sanitizeEmailHtml(
      `<img src="data:image/png;base64,iVBORw0KGgo=" title="src=${" ".repeat(60_000)}x">`,
      { remoteImages: true },
    );
    expect(html).toContain(" ".repeat(60_000));
    const start = performance.now();
    expect(hasRemoteImages(html)).toBe(false);
    expect(performance.now() - start).toBeLessThan(500);
  });

  it("limits how many rows and columns a cell may span", () => {
    expect(
      sanitizeEmailHtml('<table><tr><td width="10" rowspan="100000000" colspan="2">a</td></tr></table>'),
    ).toBe('<table><tr><td width="10" rowspan="1000" colspan="2">a</td></tr></table>');
  });

  it("drops svg data images", () => {
    expect(sanitizeEmailHtml('<img src="data:image/svg+xml;base64,PHN2Zz4=" alt="x">')).toBe(
      "<span>x</span>",
    );
  });
});

describe("htmlToText", () => {
  it("renders links with their target and keeps paragraphs", () => {
    const text = htmlToText(
      '<h2>Hello</h2><p>Read <a href="https://example.org/a">this</a> and <a href="https://example.org">https://example.org</a>.</p><ul><li>One</li></ul><img src="https://example.org/x.png" alt="x">',
    );
    expect(text).toBe("Hello\n\nRead this [https://example.org/a] and https://example.org.\n\n * One");
  });

  it("puts each table row on a line, with a separator between cells", () => {
    expect(
      htmlToText(
        '<p>Before</p><table><thead><tr><th>Name</th><th>Phone</th><th>City</th></tr></thead><tbody><tr><td>Ada</td><td></td><td>Berlin</td></tr><tr><td colspan="3">No more rows</td></tr></tbody></table><p>After</p>',
      ),
    ).toBe("Before\n\nName | Phone | City\nAda | | Berlin\nNo more rows\n\nAfter");
  });

  it("keeps the paragraphs of a layout table apart", () => {
    expect(
      htmlToText(
        "<table><tr><td>\n<table><tr><td><h1>News</h1><p>Hello Ada</p></td><td><p>Second column</p></td></tr></table>\n</td><td>&nbsp;</td></tr></table>",
      ),
    ).toBe("News\n\nHello Ada\n\nSecond column");
  });

  it.each(["<div>", "<b>", "<table><tr><td>", "<table><tr><td><b>"])(
    "converts %s nested thousands of times",
    (tags) => {
      expect(htmlToText(`<p>Hello</p>${tags.repeat(5000)}deep`)).toContain("Hello");
    },
  );

  // A table that is expanded to its spans ends the process, which no try/catch
  // can stop, so this runs in a process of its own.
  it.each(['rowspan="100000000"', 'colspan="100000000"'])(
    "converts a cell with %s without expanding it",
    { timeout: 30_000 },
    (span) => {
      const script = `const { htmlToText } = await import(${JSON.stringify(new URL("./sanitize.ts", import.meta.url).href)});
        process.stdout.write(htmlToText('<table><tr><td ${span}>One</td><td>Two</td></tr></table>'));`;
      const child = spawnSync(
        process.execPath,
        ["--max-old-space-size=128", "--import", "tsx", "--input-type=module", "--eval", script],
        { cwd: fileURLToPath(new URL("../..", import.meta.url)), encoding: "utf8", timeout: 15_000 },
      );
      expect({ status: child.status, text: child.stdout }).toEqual({ status: 0, text: "One | Two" });
    },
  );
});
