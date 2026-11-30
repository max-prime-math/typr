import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";

async function replaceSource(page: Page, source: string) {
  await page.locator(".cm-content").click();
  await page.keyboard.press("Control+A");
  await page.keyboard.insertText(source);
}

const root = String.raw`\documentclass{article}
\usepackage{amsmath,subfiles}
\newcommand{\typrtestmacro}{Hello}
\begin{document}
\subfile{3.0.chapter}
\newpage Second page.
\newpage See equation \ref{eq:test}.
\end{document}`;
const chapter = String.raw`\documentclass[main.tex]{subfiles}
\begin{document}
Initial chapter.
\begin{equation}\label{eq:test} a=b \end{equation}
\end{document}`;
const assets = /\/assets\/texyon(?:_wasm-[^/]+\.wasm|-pack\.tar-[^/]+\.gz)$/;

test("Texyon updates project pages and exports from an offline PWA reload", async ({ context, page }) => {
  test.skip(test.info().project.name.includes("mobile"), "Desktop source and preview interactions");
  const texyonRequests: string[] = [];
  const foreignRequests: string[] = [];
  const appOrigin = new URL(test.info().project.use.baseURL!).origin;
  context.on("request", (request) => {
    const url = request.url();
    if (assets.test(url)) texyonRequests.push(url);
    if (/^https?:/.test(url) && new URL(url).origin !== appOrigin) foreignRequests.push(url);
  });
  await page.goto("/");
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  expect(texyonRequests).toEqual([]);

  await page.locator('input[type="file"][multiple]').setInputFiles([
    { name: "main.tex", mimeType: "text/x-tex", buffer: Buffer.from(root) },
    { name: "3.0.chapter.tex", mimeType: "text/x-tex", buffer: Buffer.from(chapter) }
  ]);
  await page.getByRole("treeitem", { name: /main\.tex/ }).dblclick();
  await page.getByRole("button", { name: "Choose compile mode" }).click();
  await page.getByRole("menuitemradio", { name: /Texyon \(Experimental\)/ }).click();

  const viewer = page.getByRole("region", { name: "Document preview" }).locator(".texyon-preview");
  const images = viewer.locator("[data-texyon-page] img");
  await expect(images).toHaveCount(3);
  await expect(images.first()).toBeVisible();
  expect(texyonRequests.length).toBeGreaterThanOrEqual(2);
  const installed = await page.evaluate(async () => {
    const name = (await caches.keys()).find((key) => key.startsWith("typr-") && key.endsWith("-texyon-assets"));
    return name ? (await (await caches.open(name)).keys()).map(({ url }) => url) : [];
  });
  expect(installed.filter((url) => assets.test(url))).toHaveLength(2);

  const first = await images.nth(0).getAttribute("src");
  const second = await images.nth(1).getAttribute("src");
  await viewer.evaluate((element) => { element.scrollTop = 170; });
  const originalScroll = await viewer.evaluate((element) => element.scrollTop);
  expect(originalScroll).toBeGreaterThan(0);
  await page.getByRole("treeitem", { name: /chapter\.tex/ }).dblclick();
  await replaceSource(page, chapter.replace("Initial", "Edited"));
  await expect(images.nth(0)).not.toHaveAttribute("src", first!);
  await expect(images.nth(1)).toHaveAttribute("src", second!);
  expect(await viewer.evaluate((element) => element.scrollTop)).toBe(originalScroll);

  const editedLine = page.locator(".cm-line").filter({ hasText: "Edited chapter." });
  await editedLine.dblclick();
  const match = viewer.locator(".texyon-preview__highlight");
  await expect(match).toBeVisible();
  const marker = (await match.boundingBox())!;
  const firstPage = (await images.first().boundingBox())!;
  const position = { x: marker.x - firstPage.x + 3, y: marker.y - firstPage.y + marker.height / 2 };
  await page.getByRole("tab", { name: "main.tex", exact: true }).first().click();
  await expect(page.locator(".cm-content")).toContainText("\\documentclass");
  await images.first().dblclick({ position });
  await expect(editedLine).toBeVisible();
  const edited = await images.nth(0).getAttribute("src");
  await replaceSource(page, chapter.replace("\\end{document}", "\\commandThatDoesNotExist\n\\end{document}"));
  await expect(viewer.getByRole("alert")).toContainText(/undefined control sequence/i);
  await expect(images.nth(0)).toHaveAttribute("src", edited!);
  await replaceSource(page, chapter.replace("Initial", "Offline chapter"));
  await expect(viewer.getByRole("alert")).toHaveCount(0);
  await expect(images.nth(0)).not.toHaveAttribute("src", edited!);

  await expect.poll(() => page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("typr");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise<boolean>((resolve, reject) => {
        const request = database.transaction("app").objectStore("app").get("snapshot");
        request.onsuccess = () => resolve(JSON.stringify(request.result).includes("Offline chapter"));
        request.onerror = () => reject(request.error);
      });
    } finally {
      database.close();
    }
  })).toBe(true);

  // Drop Texyon's independent cache, leaving only the PWA's runtime asset cache.
  await page.evaluate(async () => {
    for (const name of await caches.keys()) if (name.startsWith("texyon-assets-")) await caches.delete(name);
  });
  await context.setOffline(true);
  await page.reload();
  await expect(images).toHaveCount(3);
  await page.getByRole("treeitem", { name: /chapter\.tex/ }).dblclick();
  await expect(page.locator(".cm-content")).toContainText("Offline chapter");
  await page.getByRole("button", { name: "Download preview" }).click();
  const downloadEvent = page.waitForEvent("download");
  await page.getByRole("menuitemradio", { name: "Output" }).click();
  const download = await downloadEvent;
  expect(download.suggestedFilename()).toBe("main.pdf");
  expect((await readFile((await download.path())!)).subarray(0, 5).toString()).toBe("%PDF-");
  await page.getByRole("treeitem", { name: /main\.tex/ }).dblclick();
  await page.getByRole("button", { name: "Choose compile mode" }).click();
  await page.getByRole("menuitemradio", { name: /pdfTeX quick/ }).click();
  await expect(images).toHaveCount(0);
  await page.getByRole("treeitem", { name: /chapter\.tex/ }).dblclick();
  await expect(page.locator(".cm-content")).toContainText("Offline chapter");
  expect(foreignRequests).toEqual([]);
});

test("Texyon uses the shared mobile pinch zoom", async ({ page }) => {
  test.skip(!test.info().project.name.includes("mobile"), "Mobile workspace only");
  await page.goto("/");
  await page.getByRole("tab", { name: "Files", exact: true }).click();
  await page.locator('input[type="file"][multiple]').setInputFiles({
    name: "pinch.tex",
    mimeType: "text/x-tex",
    buffer: Buffer.from(String.raw`\documentclass{article}\begin{document}Mobile Texyon.\end{document}`)
  });
  await page.getByRole("treeitem", { name: /pinch\.tex/ }).click();
  await page.getByRole("tab", { name: "Source", exact: true }).click();
  await page.getByRole("button", { name: "Choose compile mode" }).click();
  await page.getByRole("menuitemradio", { name: /Texyon \(Experimental\)/ }).click();
  await page.getByRole("tab", { name: "Preview", exact: true }).click();

  const image = page.locator("[data-texyon-page] img").first();
  await expect(image).toBeVisible();
  const initialWidth = (await image.boundingBox())!.width;
  const source = await image.getAttribute("src");
  await image.evaluate((target) => {
    const pinch = (type: string, points: number[]) => {
      const touches = points.map((clientX, identifier) =>
        new Touch({ clientX, clientY: 360, identifier, target })
      );
      target.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, targetTouches: touches, touches }));
    };
    pinch("touchstart", [140, 250]);
    pinch("touchmove", [105, 285]);
    pinch("touchend", []);
  });
  await expect.poll(async () => (await image.boundingBox())?.width ?? 0).toBeGreaterThan(initialWidth * 1.4);
  await expect(image).toHaveAttribute("src", source!);
});

test("Texyon previews an exam with class options, math packages, and a project image", async ({ page }) => {
  test.skip(test.info().project.name.includes("mobile"), "Desktop preview interactions");
  await page.goto("/");
  await page.locator('input[type="file"][multiple]').setInputFiles([
    {
      name: "review.tex",
      mimeType: "text/x-tex",
      buffer: Buffer.from(String.raw`\documentclass[fleqn,leqno]{exam}
\usepackage{graphicx,mathtools,tabularx,tasks}
\begin{document}
\begin{questions}
\question Review the diagram.
\[ f(x) \coloneqq x^2. \]
\begin{tabularx}{\linewidth}{Xr} Result & 2 \\ \end{tabularx}
\includegraphics[width=0.5in]{diagram.png}
\begin{tasks}(2)
\task Evaluate.
\task Explain.
\end{tasks}
\end{questions}
\end{document}`)
    },
    {
      name: "diagram.png",
      mimeType: "image/png",
      buffer: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEUlEQVR4nGNQWPAfjhiI4wAAyMIb8a+293cAAAAASUVORK5CYII=",
        "base64"
      )
    }
  ]);
  await page.getByRole("treeitem", { name: "review.tex", exact: true }).dblclick();
  await page.getByRole("button", { name: "Choose compile mode" }).click();
  await page.getByRole("menuitemradio", { name: /Texyon \(Experimental\)/ }).click();
  const rendered = page.locator("[data-texyon-page] img").first();
  await expect(rendered).toBeVisible();
  const svg = await rendered.evaluate(async (image: HTMLImageElement) => (await fetch(image.src)).text());
  expect(svg).toContain("<image");
});
