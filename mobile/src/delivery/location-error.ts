/**
 * Turns whatever the location system threw into a sentence for the delivery partner. Location is the one step of
 * "Start trip" that can fail for reasons outside the server (a blocked permission, location switched off, a browser
 * that cannot share it), so it is named instead of hiding behind a generic "Something went wrong".
 */
export function describeLocationError(error: unknown): string {
  const raw = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  const detail = raw.trim().replace(/\s+/g, " ").slice(0, 140);
  const tail = detail ? ` (${detail})` : "";
  if (/(services?|location|gps).*(disabled|switched off|turned off)/i.test(raw)) {
    return `Location is switched off on this phone. Turn it on in the quick settings, then try again.${tail}`;
  }
  if (/unavailab|not available|not supported|permissions api|secure context|https/i.test(raw)) {
    return `This device or browser cannot share location here. Open the Aaharvatika app on the phone (a web page needs https).${tail}`;
  }
  if (/denied|not granted|not authori[sz]ed|permission/i.test(raw)) {
    return `Location permission is blocked. Open the phone's Settings, find Aaharvatika, and allow location.${tail}`;
  }
  if (/time(d)? ?out/i.test(raw)) {
    return `The phone could not find your position in time. Step outside or near a window and try again.${tail}`;
  }
  return `Your location could not be started.${tail}`;
}
