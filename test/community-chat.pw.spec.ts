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

test("a signed-in reader can post and see a message rendered as plain text", async ({ page }) => {
  const submitted: Array<{ headers: Record<string, string>; body: Record<string, unknown> }> = [];
  await page.addInitScript(() => {
    localStorage.setItem("sb-127-auth-token", JSON.stringify({
      access_token: "browser-test-access-token",
      token_type: "bearer",
      expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      refresh_token: "browser-test-refresh-token",
      user: {
        id: "browser-test-user",
        aud: "authenticated",
        role: "authenticated",
        email: "reader@example.test",
        app_metadata: {},
        user_metadata: {},
      },
    }));
  });
  await page.route("**/api/chat/global/messages*", async (route) => {
    if (route.request().method() === "POST") {
      submitted.push({
        headers: route.request().headers(),
        body: route.request().postDataJSON() as Record<string, unknown>,
      });
      await route.fulfill({
        status: 201,
        contentType: "application/json",
        body: JSON.stringify({
          message: {
            seq: 1,
            userName: "Reader",
            text: "<b>hello</b>",
            createdAt: 1764522000000,
          },
        }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ messages: [] }),
    });
  });
  await page.route("**/api/telemetry/page-view", (route) =>
    route.fulfill({ status: 204 }),
  );

  await page.goto("/chat");
  const composer = page.getByRole("textbox", { name: "Message" });
  await expect(composer).toBeEnabled();
  await composer.fill("<b>hello</b>");
  await page.getByRole("button", { name: "Send", exact: true }).click();

  await expect(page.locator(".chat-message .chat-text")).toHaveText("<b>hello</b>");
  await expect(page.locator(".chat-message .chat-text b")).toHaveCount(0);
  expect(submitted).toHaveLength(1);
  expect(submitted[0].headers.authorization).toBe("Bearer browser-test-access-token");
  expect(submitted[0].body).toEqual({ text: "<b>hello</b>" });
  await expect(composer).toHaveValue("");
});

test("guest chat refreshes its one-time CAPTCHA token after each post attempt", async ({ page }) => {
  await page.route("https://challenges.cloudflare.com/turnstile/v0/api.js**", async (route) => {
    await route.fulfill({
      contentType: "application/javascript",
      body: `(() => {
        let sequence = 0;
        const widgets = new Map();
        window.turnstile = {
          render(_container, options) {
            const id = String(++sequence);
            widgets.set(id, options);
            queueMicrotask(() => options.callback("captcha-" + sequence));
            return id;
          },
          reset(id) {
            const options = widgets.get(id);
            queueMicrotask(() => options.callback("captcha-" + (++sequence)));
          },
          remove(id) {
            widgets.delete(id);
          },
          getResponse() {
            return "";
          },
        };
        window.onloadTurnstileCallback?.();
      })();`,
    });
  });

  const guestTokens: string[] = [];
  await page.route("**/api/chat/global/messages*", async (route) => {
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON() as { text: string; turnstileToken: string };
      guestTokens.push(body.turnstileToken);
      if (guestTokens.length === 1) {
        await route.fulfill({
          status: 403,
          contentType: "application/json",
          body: JSON.stringify({ error: "The security verification is invalid or expired." }),
        });
        return;
      }
      await route.fulfill({
        status: 201,
        contentType: "application/json",
        body: JSON.stringify({
          message: {
            seq: 1,
            userName: "Guest",
            text: body.text,
            createdAt: 1764522000000,
          },
        }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ messages: [] }),
    });
  });
  await page.route("**/api/telemetry/page-view", (route) =>
    route.fulfill({ status: 204 }),
  );

  await page.goto("/chat");
  const composer = page.getByRole("textbox", { name: "Message" });
  await composer.fill("Guest message");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.locator(".chat-error[role='alert']"))
    .toHaveText("The security verification is invalid or expired.");
  await page.getByRole("button", { name: "Send", exact: true }).click();

  await expect(page.locator(".chat-message .chat-text")).toHaveText("Guest message");
  expect(guestTokens).toHaveLength(2);
  expect(guestTokens[0]).not.toBe(guestTokens[1]);
});
