// Open-source build stub: the real module is part of the hosted product (see LICENSING.md).
/** Paid plugins are not in this build; send the user to the product page. */
export function startUpgrade(_plan: string, _from: string): boolean {
  window.open("https://infinibotos.com/pricing", "_blank", "noopener");
  return true;
}
