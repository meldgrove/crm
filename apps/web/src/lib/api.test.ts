import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api, ApiError, setUnauthorizedHandler } from "./api";

const respond = vi.fn<(path: string, init: RequestInit) => Response>();
const signIn = vi.fn();
let saved: { blob: Blob; name: string } | undefined;

beforeEach(() => {
  saved = undefined;
  let blob: Blob;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init: RequestInit) => respond(path, init)),
  );
  URL.createObjectURL = (value: Blob) => {
    blob = value;
    return "blob:file";
  };
  URL.revokeObjectURL = () => undefined;
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    saved = { blob, name: this.download };
  });
  setUnauthorizedHandler(signIn);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  respond.mockReset();
  signIn.mockReset();
  setUnauthorizedHandler(() => undefined);
});

/** The file's content, with a byte order mark if it has one. */
function read(blob: Blob): Promise<string> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () =>
      resolve(new TextDecoder("utf-8", { ignoreBOM: true }).decode(reader.result as ArrayBuffer));
    reader.readAsArrayBuffer(blob);
  });
}

it("saves CSV with one byte order mark, so spreadsheet programs read it as UTF-8", async () => {
  respond.mockReturnValue(
    new Response("\uFEFFName\nZoë\n", {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": 'attachment; filename="contacts-2026-12-17.csv"',
      },
    }),
  );
  await api.download("/contacts/export", { columns: ["name"] }, "contacts.csv");
  expect(respond).toHaveBeenCalledWith(
    "/api/v1/contacts/export",
    expect.objectContaining({ method: "POST", body: '{"columns":["name"]}' }),
  );
  expect(saved!.name).toBe("contacts-2026-12-17.csv");
  expect(await read(saved!.blob)).toBe("\uFEFFName\nZoë\n");
});

it("saves other files unchanged, under a name of its own when the server sends none", async () => {
  respond.mockReturnValue(new Response('{"a":1}', { headers: { "content-type": "application/json" } }));
  await api.download("/exports/full", undefined, "crm-export.json");
  expect(saved!.name).toBe("crm-export.json");
  expect(await read(saved!.blob)).toBe('{"a":1}');
});

it("reports an ended session for files and for a delete with a body, as for any request", async () => {
  respond.mockImplementation(
    () => new Response('{"error":{"code":"unauthorized","message":"Sign in again"}}', { status: 401 }),
  );
  const refused = { status: 401, message: "Sign in again" };
  await expect(api.download("/contacts/export", {}, "contacts.csv")).rejects.toMatchObject(refused);
  await expect(api.delete("/segments/1/members", { contactIds: ["2"] })).rejects.toMatchObject(refused);
  expect(signIn).toHaveBeenCalledTimes(2);
  expect(respond).toHaveBeenLastCalledWith(
    "/api/v1/segments/1/members",
    expect.objectContaining({ method: "DELETE", body: '{"contactIds":["2"]}' }),
  );
  expect(saved).toBeUndefined();
});

it("keeps the server's message and field errors", async () => {
  respond.mockReturnValueOnce(
    new Response('{"error":{"code":"invalid","message":"No","fields":{"ids":["Too many"]}}}', {
      status: 422,
    }),
  );
  await expect(api.download("/deals/export", {}, "deals.csv")).rejects.toMatchObject({
    code: "invalid",
    fields: { ids: ["Too many"] },
  });
  respond.mockReturnValueOnce(new Response("<html>", { status: 502 }));
  await expect(api.get("/me")).rejects.toEqual(new ApiError(502, "internal_error", "Request failed (502)"));
});
