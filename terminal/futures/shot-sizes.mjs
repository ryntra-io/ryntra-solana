// The six screens every view of the shelf is looked at on: a phone, a laptop, two desks, a 27" and a 4K window — the
// same six `terminal/shell/fluid-shots.mjs` walks the whole terminal on. SIZES=phone,1440 narrows a run.
export const SIX = [
  { name: "phone", width: 390, height: 844, mobile: true },
  { name: "1366", width: 1366, height: 768, mobile: false },
  { name: "1440", width: 1440, height: 900, mobile: false },
  { name: "1920", width: 1920, height: 1000, mobile: false },
  { name: "2560", width: 2560, height: 1300, mobile: false },
  { name: "3840", width: 3840, height: 2000, mobile: false },
];

/** The sizes a run was asked for, in the house's order; all six when none is named. */
export function sizesAsked(asked = process.env.SIZES) {
  const names = (asked ?? "").split(",").filter(Boolean);
  const unknown = names.filter((name) => !SIX.some((size) => size.name === name));
  if (unknown.length) throw new Error(`no such size: ${unknown.join(", ")} — one of ${SIX.map((size) => size.name).join(", ")}`);
  return names.length ? SIX.filter((size) => names.includes(size.name)) : SIX;
}
