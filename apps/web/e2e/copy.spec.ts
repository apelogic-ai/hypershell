import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";

import { setFixture, signIn } from "./session.ts";

// Every copy site in the portal uses the one icon button: named for what it copies, tooltip "Copy", and a short
// "Copied" state. Screenshots of each site in both states go to COPY_SCREENSHOT_DIR when it is set.
const screenshotDirectory = process.env.COPY_SCREENSHOT_DIR;
const agentPath = (id: string) => `/agents/${encodeURIComponent(`arn:aws:bedrock-agentcore:us-east-1:000000000000:runtime/${id}`)}`;

interface Site {
  name: string;
  open(page: Page): Promise<Locator>;
  button: string | RegExp;
}

const sites: Site[] = [
  {
    name: "agent-id",
    button: "Copy ID",
    async open(page) {
      await setFixture("backends=one&inventory=reported&agents=reset");
      await page.goto(agentPath("triage-agent-a9b8"));
      // Found by its text, since the button's name changes to "Copied".
      return page.locator("dd").filter({ hasText: "runtime/triage-agent-a9b8" });
    },
  },
  {
    name: "finding-step",
    button: "Copy Terraform",
    async open(page) {
      await setFixture("backends=one&inventory=reported&agents=reset");
      await page.goto(`${agentPath("support-agent-x1y2")}?tab=findings`);
      return page.getByRole("list", { name: "Steps" }).getByRole("listitem").first();
    },
  },
  {
    name: "register-command",
    button: "Copy command",
    async open(page) {
      await setFixture("backends=empty&enrollment=pending");
      await page.goto("/backends/connect");
      await page.getByRole("button", { name: "Create enrollment" }).click();
      return page.getByTestId("code-fragment").filter({ hasText: "aws secretsmanager create-secret" });
    },
  },
  {
    name: "connection-callback",
    button: /^Copy .+ callback URL$/u,
    async open(page) {
      await setFixture("backends=one&connections=delegated");
      await page.goto("/connections");
      return page.locator('td[data-label="OAuth callback"]').filter({ hasText: "/oauth/callback/" });
    },
  },
];

async function capture(site: Locator, name: string) {
  if (screenshotDirectory !== undefined) await site.screenshot({ path: join(screenshotDirectory, name) });
}

for (const viewport of [
  { label: "desktop", size: { width: 1280, height: 900 } },
  { label: "phone", size: { width: 400, height: 860 } },
]) {
  test.describe(`at ${viewport.label} width`, () => {
    test.use({ viewport: viewport.size });

    test.beforeEach(async ({ context, baseURL }) => {
      await signIn(context, baseURL);
      await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: baseURL! });
    });

    for (const site of sites) {
      test(`${site.name} copies with the icon button and shows Copied`, async ({ page }) => {
        const area = await site.open(page);
        const button = area.getByRole("button", { name: site.button });
        await expect(button).toBeVisible();
        await expect(button).toHaveAttribute("title", "Copy");
        await expect(button).toHaveText("");
        await area.scrollIntoViewIfNeeded();
        await capture(area, `copy-${site.name}-${viewport.label}.png`);

        await button.focus();
        await page.keyboard.press("Enter");
        const copied = area.getByRole("button", { name: "Copied" });
        await expect(copied).toHaveAttribute("title", "Copied");
        expect((await page.evaluate(() => navigator.clipboard.readText())).length).toBeGreaterThan(0);
        await capture(area, `copy-${site.name}-copied-${viewport.label}.png`);
        await expect(area.getByRole("button", { name: site.button })).toBeVisible({ timeout: 3_000 });
      });
    }
  });
}
