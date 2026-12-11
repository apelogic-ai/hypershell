import { expect, test } from "@playwright/test";

import { setFixture, signIn } from "./session.ts";

// The app frame at phone and desktop widths, against the production image and the fixture API.
test.beforeEach(async ({ context, baseURL }) => {
  await signIn(context, baseURL);
  await setFixture("backends=one");
});

const bodyOverflow = (page: import("@playwright/test").Page) => page.evaluate(() => getComputedStyle(document.body).overflow);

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
});
