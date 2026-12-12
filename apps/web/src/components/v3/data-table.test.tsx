import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { DataTable } from "./data-table.tsx";

describe("DataTable", () => {
  it("keeps every stacked mobile label at least 11 pixels tall", () => {
    render(
      <DataTable
        columns="1fr 1fr"
        head={["Name", "State"]}
        rows={[[<span key="name">Example</span>, <span key="state">Ready</span>]]}
        empty="No rows."
        label="Examples"
        stackOnPhone
      />,
    );

    for (const cell of screen.getAllByRole("cell")) {
      const sizeClass = [...cell.classList].find((name) => /^before:text-\[[0-9]+px\]$/u.test(name));
      expect(sizeClass, "a stacked mobile label font-size class").toBeDefined();
      expect(Number(/\[([0-9]+)px\]/u.exec(sizeClass!)?.[1])).toBeGreaterThanOrEqual(11);
    }
  });
});
