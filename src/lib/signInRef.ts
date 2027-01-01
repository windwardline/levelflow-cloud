// Gmail groups mail that shares a subject and folds away the part that repeats,
// which for a second sign-in email is the button. So each link returns to the site
// with a short random reference, and the subject template in
// scripts/ops/update-auth-brand.sh prints it. It names nothing and proves nothing.
//
// Production only. Supabase accepts any address on its own site, whatever the
// query, and checks every other address against an allow list that may be exact.
const SITE = "https://levelflow.windwardline.com";

export function newSignInRef(): string {
  return Array.from(
    crypto.getRandomValues(new Uint8Array(2)),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
}

export function returnAddress(appUrl: string, ref: string): string {
  return appUrl === SITE || appUrl === `${SITE}/` ? `${SITE}/?ref=${ref}` : appUrl;
}

// Null when there is nothing of ours to remove. Only the reference comes out: the
// sign-in itself is read from the same URL (src/lib/donateEntry.ts has the history).
export function urlWithoutSignInRef(href: string): string | null {
  const url = new URL(href);
  if (!/^[0-9a-f]{4}$/.test(url.searchParams.get("ref") ?? "")) {
    return null;
  }
  url.searchParams.delete("ref");
  return `${url.pathname}${url.search}${url.hash}`;
}

export function clearSignInRef(): void {
  const clean = urlWithoutSignInRef(window.location.href);
  if (clean !== null) {
    window.history.replaceState(window.history.state, "", clean);
  }
}
