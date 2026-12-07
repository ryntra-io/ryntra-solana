/**
 * An event's own picture on the «Predictions» shelf. The picture is the provider's — Polymarket's, as Jupiter lists it —
 * and the page never asks another site for it: it asks Ryntra's own address (`SHELF_IMAGE_PATH`), which brings a
 * picture only from a host on this list, over https. An address anywhere else is no picture: the page keeps the
 * quiet disc with the event's first letter.
 *
 * Shared by the screens and the route; nothing here reads the network.
 */

/** The hosts an event's picture may be brought from: where Jupiter's events keep theirs (read live 01.12.2026). */
export const SHELF_IMAGE_HOSTS: ReadonlySet<string> = new Set(["polymarket-upload.s3.us-east-2.amazonaws.com"]);

export const SHELF_IMAGE_PATH = "/api/predictions/shelf/image";

/** A picture's address, when it may be brought: https, a listed host, its own port, nobody's name or password. */
export function shelfImageUrl(value: string | null | undefined): URL | null {
  if (!value || value.length > 600) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.port !== "" || url.username !== "" || url.password !== "" || !SHELF_IMAGE_HOSTS.has(url.hostname)) return null;
  return url;
}

/** Where a page asks for an event's picture — Ryntra's own address — or null when there is none to bring. */
export function shelfImageSrc(value: string | null | undefined): string | null {
  const url = shelfImageUrl(value);
  return url ? `${SHELF_IMAGE_PATH}?u=${encodeURIComponent(url.toString())}` : null;
}
