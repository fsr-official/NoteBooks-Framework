import { join } from "node:path";
import { expect, test } from "@playwright/test";

test.use({
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
});

test("uses responsive summary placement and supports details and glossary touch/keyboard interaction", async ({ page }) => {
  await page.setContent(`
    <head><meta name="viewport" content="width=device-width, initial-scale=1"></head>
    <main class="root">
      <details class="condensed">
        <summary>Condensed view</summary>
        <nav aria-label="Condensed note outline">
          <ol class="condensedList"><li><a href="#section-one">1 Section one</a><p>Only its summary.</p></li></ol>
        </nav>
      </details>
      <article class="next-reader-content">
        <div class="markdown-content">
          <section class="note-section has-study-summary" data-id="section-one">
            <h2 id="section-one">1. Section one</h2>
            <aside class="summaryRail"><span class="summaryLabel">Study summary</span><p>Only its summary.</p></aside>
            <details class="summaryMobile"><summary>Summary</summary><p>Only its summary.</p></details>
            <p>Body content.</p>
            <p><span class="glossary" tabindex="0" role="term" aria-describedby="definition">
              <abbr>Work</abbr><span id="definition" class="glossarySrOnly">Definition: Energy transfer.</span>
              <span class="glossaryDefinition" role="tooltip" aria-hidden="true">Energy transfer.</span>
            </span></p>
          </section>
        </div>
      </article>
    </main>
  `);
  await page.addStyleTag({
    path: join(process.cwd(), "src/components/monolithic-notes/monolithic-notes.module.css"),
  });

  const rail = page.locator(".summaryRail");
  const mobileSummary = page.locator(".summaryMobile");
  await expect(rail).toBeHidden();
  await expect(mobileSummary).toBeVisible();
  await expect(page.getByRole("heading", { name: "1. Section one" })).toBeVisible();

  await page.getByText("Work", { exact: true }).tap();
  const glossary = page.locator(".glossary");
  const tooltip = page.locator(".glossaryDefinition");
  await expect(glossary).toBeFocused();
  await expect(tooltip).toBeVisible();

  await mobileSummary.locator("summary").tap();
  await expect(mobileSummary).toHaveAttribute("open", "");
  await expect(mobileSummary.getByText("Only its summary.")).toBeVisible();

  await page.setViewportSize({ width: 1024, height: 900 });
  await expect(rail).toBeVisible();
  await expect(mobileSummary).toBeHidden();

  await page.locator(".condensed > summary").focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".condensed")).toHaveAttribute("open", "");
  await expect(page.getByRole("navigation", { name: "Condensed note outline" })).toBeVisible();
});
