/** Pure helpers for <ib-network-test> (components/network-test.ts); no DOM. */

export type NetworkTestResult = {
  label: string;
  host: string;
  ok: boolean;
  status?: number;
  ms: number;
  kind?: string;
  code?: string;
  hint?: string;
};

export type NetworkTestResponse = {
  ok: boolean;
  reachable: number;
  total: number;
  checkedAt?: string;
  results: NetworkTestResult[];
};

/** True for the network-failure wording from src/infra/network-error.ts. */
export function isNetworkErrorText(text: string | null | undefined): boolean {
  return Boolean(text && /^Couldn't reach /.test(text));
}

export function summarizeNetworkTest(res: NetworkTestResponse): string {
  if (res.ok) return `Connected: this workspace reached all ${res.total} services.`;
  if (res.reachable === 0) {
    return "No connection: this workspace couldn't reach any service. Try again in a minute; if it keeps failing, contact support.";
  }
  return `Partly connected: ${res.reachable} of ${res.total} services reachable. The ones that failed are listed below.`;
}
