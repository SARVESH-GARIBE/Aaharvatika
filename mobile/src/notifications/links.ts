/**
 * The server sends an in-app path in the web's words (/kitchen/qr, /trip/<id>). The phone's own screens are flat, so each
 * one is mapped here. A path nobody here knows opens nothing (null): a notification can never send the app somewhere odd.
 */
export function screenFor(link: string | null): string | null {
  if (!link) return null;
  if (link === "/kitchen/qr") return "/kitchen-station-qr";
  if (link === "/kitchen/menu") return "/kitchen-menu";
  if (link === "/kitchen/today") return "/kitchen-today";
  const trip = /^\/trip\/([0-9a-f-]{36})$/i.exec(link);
  if (trip) return `/trip/${trip[1]}`;
  return null;
}
