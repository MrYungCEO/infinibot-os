// Open-source build stub: the real module is part of the hosted product (see LICENSING.md).
export const KINGLYVAULT_CEO_URL_DEFAULT = ""
export const KINGLYVAULT_DOWNLOADS_URL_DEFAULT = ""
export const VAULT_INCLUDED_LABEL = "Included"
export const VAULT_UNLOCK_ACTION = "Unlock"
export const VAULT_DOWNLOADS_ACTION = "Download"
export type KinglyVaultUrls = { ceoUrl: string; downloadsUrl: string }
export function kinglyVaultUrls(_env: Record<string, unknown> = {}): KinglyVaultUrls { return { ceoUrl: "", downloadsUrl: "" } }
export function isRetiredContentHost(_h: unknown): boolean { return false }
export function oneProductHref(..._a: unknown[]): string { return "" }
export function planDisplayName(p: unknown): string { return typeof p === "string" ? p : "" }
