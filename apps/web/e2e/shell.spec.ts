import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

import { setFixture, signIn } from "./session.ts";

// The app frame at phone and desktop widths, against the production image and the fixture API.
test.beforeEach(async ({ context, baseURL }) => {
  await signIn(context, baseURL);
  await setFixture("backends=one");
});

const bodyOverflow = (page: import("@playwright/test").Page) => page.evaluate(() => getComputedStyle(document.body).overflow);
const screenshotDirectory = process.env.SHELL_SCREENSHOT_DIR;
const PRODUCTION = "/backends/7f3c2a10-4b8e-4c1d-9a2f-5e6b7c8d9e01";

test.describe("at phone width", () => {
  test.use({ viewport: { width: 400, height: 860 } });

  test("the sidebar gives way to a menu bar whose full-screen menu locks the page and closes on navigation", async ({ page }) => {
    await page.goto("/backends");
    await expect(page.locator("aside")).toBeHidden();
    const open = page.getByRole("button", { name: "Open menu" });
    await expect(open).toBeVisible();
    // The page starts right under the bar, not pushed down by spare height.
    const bar = await page.locator("header").boundingBox();
    const main = await page.locator("main").boundingBox();
    expect(main!.y).toBe(bar!.y + bar!.height);

    await open.click();
    const menu = page.getByRole("dialog", { name: "Menu" });
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("navigation", { name: "Govern" })).toBeVisible();
    await expect(menu.getByRole("link", { name: /Alex Example/u })).toHaveAttribute("href", "/settings");
    await expect(menu.getByRole("button", { name: "Sign out" })).toHaveCount(0);
    // Full screen once the opening animation has finished.
    await expect.poll(() => menu.boundingBox()).toEqual({ x: 0, y: 0, width: 400, height: 860 });
    await expect.poll(() => bodyOverflow(page)).toBe("hidden");

    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect.poll(() => bodyOverflow(page)).not.toBe("hidden");

    await open.click();
    await menu.getByRole("link", { name: "Agents" }).click();
    await expect(page).toHaveURL(/\/agents$/);
    await expect(menu).toBeHidden();
    if (screenshotDirectory !== undefined) {
      await page.screenshot({ path: join(screenshotDirectory, "mobile-navigation.png"), fullPage: true });
    }
  });
});

test.describe("at desktop width", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test("the sidebar stays and there is no menu button", async ({ page }) => {
    await page.goto("/backends");
    await expect(page.locator("aside")).toBeVisible();
    await expect(page.locator("aside").getByRole("navigation", { name: "Govern" })).toBeVisible();
    expect((await page.locator("aside").boundingBox())!.height).toBe(900);
    await expect(page.getByRole("button", { name: "Open menu" })).toBeHidden();
  });

  test("a long main pane scrolls without moving the sidebar or user footer", async ({ page }) => {
    await setFixture("backends=one&inventory=reported&scans=reset");
    await page.goto(`${PRODUCTION}?tab=inventory`);

    const aside = page.locator("aside");
    const main = page.locator("main");
    const user = aside.getByRole("link", { name: /Alex Example/u });
    await expect(user).toBeVisible();
    const asideBefore = await aside.boundingBox();
    const userBefore = await user.boundingBox();
    expect(asideBefore).toEqual({ x: 0, y: 0, width: 236, height: 900 });

    // The tab's sections stream in, so wait for the last one and scroll again on each try.
    await expect(page.getByRole("table", { name: "Details" })).toBeVisible();
    await expect.poll(() => main.evaluate((element) => {
      element.scrollTo({ top: element.scrollHeight });
      return element.scrollTop;
    })).toBeGreaterThan(0);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    expect(await aside.boundingBox()).toEqual(asideBefore);
    expect(await user.boundingBox()).toEqual(userBefore);
    await expect(user).toBeVisible();

    if (screenshotDirectory !== undefined) {
      await page.screenshot({ path: join(screenshotDirectory, "fixed-sidebar-desktop.png") });
    }
  });
});

test("a page loads only its own data; the sidebar prefetches no other destination", async ({ page }) => {
  const requested: string[] = [];
  page.on("request", (request) => requested.push(request.url()));
  await page.goto("/runs");
  await expect(page.getByRole("heading", { name: "Runs", level: 1 })).toBeVisible();
  // Long enough for viewport prefetching, which Next starts as soon as links render.
  await page.waitForTimeout(2_000);
  // The sidebar's destinations, as its links name them.
  const destinations = await page.locator("aside a[href], nav a[href]").evaluateAll((links) =>
    [...new Set(links.map((link) => new URL((link as HTMLAnchorElement).href).pathname))]);
  expect(destinations.length).toBeGreaterThan(4);
  const prefetched = requested
    .map((url) => new URL(url))
    .filter((url) => url.searchParams.has("_rsc"))
    .map((url) => url.pathname)
    .filter((path) => path !== "/runs" && destinations.includes(path));
  expect(prefetched).toEqual([]);
  if (screenshotDirectory !== undefined) {
    // The evidence: every request the page made, in order (path and the RSC marker only).
    const list = requested.map((url) => {
      const parsed = new URL(url);
      return `${parsed.pathname}${parsed.searchParams.has("_rsc") ? " (_rsc)" : ""}`;
    });
    writeFileSync(join(screenshotDirectory, "network-runs.txt"), `${list.join("\n")}\n`);
    await page.screenshot({ path: join(screenshotDirectory, "network-runs-desktop.png"), fullPage: true });
  }
});
