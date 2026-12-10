/**
 * Whether «Contacts» stands, open by default: its tab and its menu item are there
 * unless `NEXT_PUBLIC_RYNTRA_CONTACTS=closed`, the emergency stop. Its own file, so the menu reads it without the screen.
 * The server keeps its own switch (`RYNTRA_CONTACTS`, `lib/contacts/service.server.ts`) on the same rule.
 */
export function contactsOpen(flag: string | undefined = process.env.NEXT_PUBLIC_RYNTRA_CONTACTS): boolean {
  return (flag?.trim().toLowerCase() ?? '') !== 'closed';
}
