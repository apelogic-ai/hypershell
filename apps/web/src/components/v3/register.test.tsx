import { act, fireEvent, render as renderView, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NotificationsProvider } from "@/components/notifications.tsx";
import { bootstrapSnippet, governorSecretCommand, regionOnlySnippet, secretCommand } from "@/lib/onboarding.ts";

import { RegisterStepOne, RegisterStepTwo, RegistrationStatusRow } from "./register-steps";

const render = (view: ReactNode) => renderView(view, { wrapper: NotificationsProvider });
const notifications = () => within(screen.getByRole("region", { name: "Notifications" }));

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
  const MASKED = "enr_••••••••••••••••";
  const SECRET_PARTS = ["6d1f0b2e", "Q2x0dV9leGFtcGxl"];
  let writeText: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  });
  afterEach(() => vi.useRealTimers());

  const renderStep = () => render(<RegisterStepTwo enrollment={enrollment} apiUrl="https://api.example.test" />);
  const fragments = () => screen.getAllByTestId("code-fragment");

  it("has no summary box above the steps, and asks to copy the code now", () => {
    vi.useFakeTimers({ now: new Date("2026-12-04T12:06:00Z") });
    renderStep();
    for (const gone of ["Enrollment token", "Connection", "Outbound from the backend only"]) {
      expect(screen.queryByText(gone)).toBeNull();
    }
    expect(screen.getByText("Copy it now. It is shown only once.")).toBeInTheDocument();
    expect(notifications().getByText("Enrollment created.")).toBeVisible();
  });

  it("counts down to the expiry inside the code section, with the exact UTC time on hover", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-04T12:06:00Z") });
    renderStep();
    const expiry = screen.getByTestId("code-expiry");
    expect(expiry).toHaveTextContent("Expires in 54 minutes · single use");
    expect(expiry).toHaveAttribute("title", "Dec 4 13:00 UTC");
    expect(expiry).toHaveAttribute("dateTime", enrollment.expiresAt);
    await act(async () => { vi.advanceTimersByTime(30_000); });
    expect(expiry).toHaveTextContent("Expires in 53 minutes · single use"); // 53.5 rounds down, never up
    await act(async () => { vi.advanceTimersByTime(30_000); });
    expect(expiry).toHaveTextContent("Expires in 53 minutes · single use");
    await act(async () => { vi.advanceTimersByTime(52 * 60_000 + 30_000); });
    expect(expiry).toHaveTextContent("Expires in 30 seconds · single use");
  });

  it("says Expired once past and offers a new code", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-04T12:59:59Z") });
    renderStep();
    expect(screen.queryByRole("link", { name: "Get a new code" })).toBeNull();
    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(screen.getByTestId("code-expiry")).toHaveTextContent(/^Expired$/);
    expect(screen.getByRole("link", { name: "Get a new code" })).toHaveAttribute("href", "/backends/connect");
    expect(vi.getTimerCount()).toBe(0); // nothing left to count, so the tick stops
  });

  it("gives each step its own fragment with a copy button, and keeps step three as prose", () => {
    renderStep();
    for (const name of ["Your code", "1. Store the code in your AWS account", "2. Register the account", "3. Install HyperShell"]) {
      expect(screen.getByRole("heading", { name })).toBeInTheDocument();
    }
    expect(fragments()).toHaveLength(3);
    expect(fragments().map((fragment) => within(fragment).getByRole("button", { name: /^Copy / }).getAttribute("aria-label")))
      .toEqual(["Copy code", "Copy command", "Copy Terraform"]);
    expect(fragments()[1]).toHaveTextContent("aws secretsmanager create-secret");
    expect(fragments()[2]).toHaveTextContent("registration = {");
    expect(screen.getByText(/Apply the HyperShell AgentCore module/)).toBeInTheDocument();
  });

  it("masks the code by default, in the code fragment, the command and the summary", () => {
    const { container } = renderStep();
    expect(within(fragments()[0]).getByText(MASKED)).toBeInTheDocument();
    expect(fragments()[1]).toHaveTextContent(`--secret-string '${MASKED}'`);
    for (const part of SECRET_PARTS) expect(container.textContent).not.toContain(part);
    expect(screen.getAllByRole("button", { name: "Show code" })).toHaveLength(2);
  });

  it("reveals and hides the code in both places", () => {
    renderStep();
    fireEvent.click(within(fragments()[0]).getByRole("button", { name: "Show code" }));
    expect(fragments()[0]).toHaveTextContent(enrollment.code);
    expect(fragments()[1]).toHaveTextContent(enrollment.code);
    expect(screen.getAllByRole("button", { name: "Hide code" })).toHaveLength(2);
    fireEvent.click(within(fragments()[1]).getByRole("button", { name: "Hide code" }));
    expect(fragments()[0]).toHaveTextContent(MASKED);
    expect(fragments()[1]).not.toHaveTextContent(enrollment.code);
  });

  it("copies the exact real text of each fragment, even while the code is masked", async () => {
    renderStep();
    const expected = [enrollment.code, secretCommand(enrollment.code), bootstrapSnippet("https://api.example.test")];
    for (const [index, text] of expected.entries()) {
      await act(async () => {
        fireEvent.click(within(fragments()[index]!).getByRole("button", { name: /^Copy / }));
      });
      expect(writeText).toHaveBeenLastCalledWith(text);
    }
    expect(writeText.mock.calls[1]![0]).toContain(enrollment.code);
  });

  it("confirms a copy on the button itself, without a notification", async () => {
    renderStep();
    await act(async () => {
      fireEvent.click(within(fragments()[0]).getByRole("button", { name: "Copy code" }));
    });
    expect(within(fragments()[0]).getByRole("button", { name: "Copied" })).toBeInTheDocument();
    expect(notifications().queryByText(/copied/iu)).toBeNull();
  });

  it("says in the notification corner when copying fails", async () => {
    writeText.mockRejectedValueOnce(new Error("clipboard unavailable"));
    renderStep();
    await act(async () => {
      fireEvent.click(within(fragments()[0]).getByRole("button", { name: "Copy code" }));
    });
    expect(notifications().getByRole("alert")).toHaveTextContent("Could not copy. Select the text and copy it.");
    expect(within(fragments()[0]).getByRole("button", { name: "Copy code" })).toBeInTheDocument();
    expect(within(fragments()[0]).queryByRole("button", { name: "Copied" })).toBeNull();
    // The code is hidden, so the masked text is never selected as if it were the code.
    expect(window.getSelection()?.toString()).toBe("");
  });
});

describe("register step two with a published Governor package", () => {
  const governorPackage = { version: "v0.1.3", sha256: "9f24a87fced98e1430862a5ae2174575a26f4c4b9415b6d1e798f462d81b47c9" };
  let writeText: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  });

  const renderStep = () => render(
    <RegisterStepTwo enrollment={enrollment} apiUrl="https://api.example.test" governorPackage={governorPackage} />,
  );
  const fragments = () => screen.getAllByTestId("code-fragment");

  it("asks only to store the code and apply one ready install, whose only blank is the AWS region", () => {
    renderStep();
    expect(screen.getAllByRole("heading").map((heading) => heading.textContent))
      .toEqual(["Your code", "1. Store the code in your AWS account", "2. Install HyperShell"]);
    expect(fragments()).toHaveLength(4);
    expect(fragments()[1]).toHaveTextContent("--name hypershell/governor-credential");
    expect(fragments()[2]).toHaveTextContent('aws_region = "<your AWS region>"');
    expect(fragments()[2]).toHaveTextContent("ref=v0.1.3");
    expect(fragments()[3]).toHaveTextContent("terraform init terraform apply");
    expect(screen.queryByText(/agentcore-bootstrap/u)).toBeNull();
    expect(screen.getByText(/registers this account with the code/u)).toBeInTheDocument();
  });

  it("copies the real code into the secret command and the install exactly as shown", async () => {
    renderStep();
    expect(fragments()[1]).not.toHaveTextContent(enrollment.code);
    const expected = [
      governorSecretCommand(enrollment.code),
      regionOnlySnippet("https://api.example.test", governorPackage),
      "terraform init\nterraform apply",
    ];
    for (const [offset, text] of expected.entries()) {
      await act(async () => {
        fireEvent.click(within(fragments()[offset + 1]!).getByRole("button", { name: /^Copy / }));
      });
      expect(writeText).toHaveBeenLastCalledWith(text);
    }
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
    expect(screen.queryByRole("button", { name: "Check now" })).toBeNull();
  });
});
