import { describe, expect, it } from "vite-plus/test";

import { isPdfAssetUrl } from "./PdfDocumentNavigation.ts";

describe("PDF document navigation", () => {
  it.each([
    ["http://127.0.0.1:3773/api/assets/token/guide.pdf", true],
    ["https://host.test/sandbox/worker-1/api/assets/token/guide.PDF", true],
    ["https://host.test/api/assets/token/index.html", false],
    ["https://example.com/paper.pdf", false],
  ])("treats %s as a PDF asset: %s", (url, expected) => {
    expect(isPdfAssetUrl(url)).toBe(expected);
  });
});
