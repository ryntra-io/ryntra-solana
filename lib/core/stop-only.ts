/**
 * A switch that only stops: open unless the deployment says `closed` — or `off`, the word the older
 * switches closed with. Unset, empty or any other word is open.
 *
 * One rule for both sides of a switch: the browser's (`NEXT_PUBLIC_…`, read by the frame and the agent's line) and the
 * server's own (read by the engine), so a screen never offers what the engine then refuses. Pure, no imports: the frame
 * takes it without anything else.
 */
export function stopOnly(value: string | undefined): boolean {
  const said = value?.trim().toLowerCase();
  return said !== "closed" && said !== "off";
}
