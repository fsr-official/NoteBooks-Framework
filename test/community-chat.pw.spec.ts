import { expect, test } from "@playwright/test";

test("community chat page is discoverable and renders public messages", async ({ page }) => {
  await page.route("**/api/chat/global/messages*", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        messages: [
          {
            seq: 1,
            userName: "Reader",
            text: "Hello from the community.",
            createdAt: 1764522000000,
          },
        ],
      }),
    });
  });
  await page.route("**/api/telemetry/page-view", (route) =>
    route.fulfill({ status: 204 }),
  );

  await page.goto("/chat");

  await expect(page).toHaveURL(/\/chat$/);
  await expect(page.getByRole("heading", { name: "Community chat" })).toBeVisible();
  await expect(page.getByText("Hello from the community.", { exact: true })).toBeVisible();

  const navigation = page.getByRole("navigation", { name: "Main navigation" });
  await expect(navigation.getByRole("link", { name: "Chat", exact: true }))
    .toHaveAttribute("aria-current", "page");
  await expect(navigation.getByRole("link", { name: "Chat", exact: true }))
    .toHaveAttribute("href", "/chat");
  await expect(page.getByRole("link", { name: "sign in", exact: true }))
    .toHaveAttribute("href", "/login");
});
