import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useUrlSearchText } from "./url-search";

afterEach(() => vi.useRealTimers());

describe("useUrlSearchText", () => {
  it("searches after a pause while typing", () => {
    vi.useFakeTimers();
    const onSearch = vi.fn();
    const { result } = renderHook(({ value }) => useUrlSearchText(value, onSearch), {
      initialProps: { value: undefined as string | undefined },
    });
    act(() => result.current[1]("acme"));
    expect(onSearch).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(300));
    expect(onSearch).toHaveBeenCalledWith("acme");
  });

  it("follows the URL when a link clears the search, instead of restoring the old term", () => {
    vi.useFakeTimers();
    const onSearch = vi.fn();
    const { result, rerender } = renderHook(({ value }) => useUrlSearchText(value, onSearch), {
      initialProps: { value: "acme" as string | undefined },
    });
    expect(result.current[0]).toBe("acme");

    rerender({ value: undefined });
    act(() => vi.advanceTimersByTime(300));
    expect(result.current[0]).toBe("");
    expect(onSearch).not.toHaveBeenCalled();
  });
});
