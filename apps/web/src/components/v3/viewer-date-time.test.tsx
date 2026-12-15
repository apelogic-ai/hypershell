import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ViewerDateTime } from "./viewer-date-time";

describe("ViewerDateTime", () => {
  afterEach(() => vi.restoreAllMocks());

  it("shows UTC input in the viewer's Pacific timezone after the browser loads", async () => {
    const browserTime = vi.spyOn(Date.prototype, "toLocaleString")
      .mockReturnValue("12/11/2026, 8:00:00 PM");

    render(<ViewerDateTime value="2026-12-12T04:00:00.000Z" />);

    expect(await screen.findByText("12/11/2026, 8:00:00 PM")).toBeVisible();
    expect(screen.getByText("12/11/2026, 8:00:00 PM")).toHaveAttribute(
      "dateTime",
      "2026-12-12T04:00:00.000Z",
    );
    expect(browserTime).toHaveBeenCalledWith();
  });

  it("shows an unreadable timestamp as received", async () => {
    render(<ViewerDateTime value="not-a-time" />);

    expect(await screen.findByText("not-a-time")).toBeVisible();
  });
});
