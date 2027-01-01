import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { LegalDocumentPanel } from "../src/components/legal/LegalDocumentPanel";
import { LEGAL_SLUGS, legalDocument } from "../src/lib/legalDocuments";
import { SUPPORT_EMAIL, SUPPORT_MAILTO } from "../src/lib/support";

// Owner ruling, 2026-12-31: every product gives one contact address,
// help@windwardline.com, with a subject naming the app. login@ only sends sign-in
// mail, and hello@ and mlp@ belong to other sites, so none of them is a contact
// address here.
const EMAIL_LINK = `<a href="${SUPPORT_MAILTO}">${SUPPORT_EMAIL}</a>`;
const ADDRESS = /[\w.%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}\b/gi;
const TEXT_FILE = /\.(?:html|tsx?|css|js|json|svg|txt|xml|webmanifest)$/;
// The sign-in field's placeholder. example.com is reserved and reaches nobody.
const PLACEHOLDER = "trader@example.com";

function publishedFiles(): string[] {
  const under = (root: string) =>
    readdirSync(root, { recursive: true }).map((file) => join(root, String(file)));
  return ["index.html", ...under("public"), ...under("src")]
    .filter((file) => TEXT_FILE.test(file));
}

describe("the one contact address (owner ruling, 2026-12-31)", () => {
  it("is help@windwardline.com, under a subject that names the app", () => {
    assert.equal(SUPPORT_EMAIL, "help@windwardline.com");
    assert.equal(SUPPORT_MAILTO, "mailto:help@windwardline.com?subject=%5BLevelflow%5D%20Help");
  });

  it("is the only address in anything the site publishes", () => {
    const found = new Map<string, string[]>();
    for (const file of publishedFiles()) {
      for (const [address] of readFileSync(file, "utf8").matchAll(ADDRESS)) {
        found.set(address, [...(found.get(address) ?? []), file]);
      }
    }
    // Equality, not absence: a sweep that read nothing would find no help@ either.
    assert.deepEqual([...found.keys()].sort(), [SUPPORT_EMAIL, PLACEHOLDER], [...found].join("\n"));
    assert.deepEqual(found.get(PLACEHOLDER), ["src/components/auth/AuthScreen.tsx"]);
  });

  it("is where the privacy notice sends a deletion request, as a link in both presentations", () => {
    const request = legalDocument("privacy").paragraphs.filter((text) => /deletion/.test(text));
    assert.equal(request.length, 1);
    assert.ok(request[0].includes(SUPPORT_EMAIL), request[0]);

    const published = readFileSync("public/legal/privacy.html", "utf8");
    assert.ok(published.includes(`<p>${request[0].replace(SUPPORT_EMAIL, EMAIL_LINK)}</p>`));

    const surface = renderToStaticMarkup(<LegalDocumentPanel slug="privacy" />);
    const links = [...surface.matchAll(/<a [^>]*href="([^"]+)"[^>]*>([^<]*)<\/a>/g)];
    assert.deepEqual(links.map((link) => [link[1], link[2]]), [[SUPPORT_MAILTO, SUPPORT_EMAIL]]);
    // The sentence around the link survives being split for it.
    assert.ok(surface.replace(/<[^>]+>/g, "").includes(request[0]));
  });

  it("leaves no document sending the reader to an unnamed channel", () => {
    for (const slug of LEGAL_SLUGS) {
      for (const paragraph of legalDocument(slug).paragraphs) {
        assert.doesNotMatch(paragraph, /\bchannel\b/i, slug);
      }
    }
  });
});
