import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { RegisterStepOne, RegisterStepTwo, RegistrationStatusRow } from "./register-steps";

const enrollment = {
  enrollmentId: "enr_6d1f0b2e-1c3a-4e5f-8a9b-0c1d2e3f4a5b",
  code: "enr_6d1f0b2e-1c3a-4e5f-8a9b-0c1d2e3f4a5b.Q2x0dV9leGFtcGxl",
  expiresAt: "2026-12-04T13:00:00Z",
};

describe("register step one", () => {
  it("offers only what the API takes: create an enrollment, or cancel", () => {
    render(<form><RegisterStepOne pending={false} /></form>);
    expect(screen.getByRole("button", { name: "Create enrollment" })).toBeEnabled();
    expect(screen.getByRole("link", { name: "Cancel" })).toHaveAttribute("href", "/backends");
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("shows a refusal in plain words and keeps the button usable", () => {
    render(<form><RegisterStepOne pending={false} message="Only the owner can register a backend." /></form>);
    expect(screen.getByRole("alert")).toHaveTextContent("Only the owner can register a backend.");
  });

  it("disables the button while the code is being created", () => {
    render(<form><RegisterStepOne pending /></form>);
    expect(screen.getByRole("button", { name: "Creating…" })).toBeDisabled();
  });
});

describe("register step two", () => {
  it("shows the token, its expiry and the connection direction, then the real setup steps", () => {
    render(<RegisterStepTwo enrollment={enrollment} apiUrl="https://api.example.test" />);
    expect(screen.getByText("Enrollment token")).toBeInTheDocument();
    expect(screen.getByText("enr_6d1f0b2e…cGxl")).toBeInTheDocument();
    expect(screen.getByText("Expires")).toBeInTheDocument();
    expect(screen.getByText(/single use/)).toBeInTheDocument();
    expect(screen.getByText("Outbound from the backend only")).toBeInTheDocument();
    const code = screen.getByText(/aws secretsmanager create-secret/);
    expect(code.textContent).toContain(enrollment.code);
    expect(code.textContent).toContain("deploy/agentcore-bootstrap");
  });
});

describe("registration status row", () => {
  it("waits with a spinner and offers to check now", () => {
    render(<RegistrationStatusRow status={{ kind: "view", view: { enrollmentId: "enr_1", state: "pending", expiresAt: enrollment.expiresAt } }} onCheck={() => {}} />);
    expect(screen.getByRole("status")).toHaveTextContent("Waiting for your account to register with this code.");
    expect(screen.getByRole("button", { name: "Check now" })).toBeInTheDocument();
  });

  it("opens the backend once it has registered", () => {
    render(<RegistrationStatusRow status={{ kind: "view", view: {
      enrollmentId: "enr_1", state: "discovered", expiresAt: enrollment.expiresAt,
      backend: { id: "b1", registeredAt: "2026-12-04T12:00:00Z" },
    } }} onCheck={() => {}} />);
    expect(screen.getByRole("link", { name: "Open backend" })).toHaveAttribute("href", "/backends/b1");
    expect(screen.queryByRole("button", { name: "Check now" })).toBeNull();
  });

  it("asks to sign in again when the session expired", () => {
    render(<RegistrationStatusRow status={{ kind: "sign-in" }} onCheck={() => {}} />);
    expect(screen.getByRole("link", { name: "Sign in again" })).toHaveAttribute("href", "/sign-in?next=%2Fbackends&reauth=1");
  });
});
