import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import type { AppState } from "@/lib/app-context.tsx";
import { AccountSettings } from "./account-settings";

const app: AppState = {
  tenant: { id: "example-tenant" },
  user: {
    id: "user-123",
    name: "Alex Example",
    email: "alex@example.test",
    providerLabel: "Example sign-in",
    role: "admin",
  },
};

describe("AccountSettings", () => {
  it("shows the signed-in account and signs out from this page", () => {
    render(<AccountSettings app={app} />);
    expect(screen.getByRole("heading", { name: "Account" })).toBeInTheDocument();
    for (const value of ["Alex Example", "alex@example.test", "user-123", "example-tenant", "Example sign-in"]) {
      expect(screen.getByText(value)).toBeInTheDocument();
    }
    const form = screen.getByRole("button", { name: "Sign out" }).closest("form");
    expect(form).toHaveAttribute("method", "post");
    expect(form).toHaveAttribute("action", "/sign-out");
  });

  it("keeps account deletion visibly unavailable and impossible to trigger", async () => {
    const user = userEvent.setup();
    render(<AccountSettings app={app} />);
    const button = screen.getByRole("button", { name: "Delete account — Not available yet" });
    expect(screen.getByRole("region", { name: "Danger zone" })).toHaveClass("border-red-700");
    expect(button).toHaveAttribute("data-variant", "destructiveOutline");
    expect(button).toBeDisabled();
    expect(button.closest("form")).toBeNull();
    await user.click(button);
    expect(button).toBeDisabled();
  });
});
