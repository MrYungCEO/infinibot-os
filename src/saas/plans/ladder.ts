// Open-source build stub: the real module is part of the hosted product (see LICENSING.md).
const row = (key: string, name: string) => ({ key, name, priceUsdMonth: 0, cloud: false });
export const LADDER_KEYS = ["free", "starter", "cloud", "pro", "agency"] as const;
export const PLANS: Record<string, any> = Object.fromEntries(
  LADDER_KEYS.map((k) => [k, row(k, k[0].toUpperCase() + k.slice(1))]),
);
export const PLAN_CAPABILITIES: Record<string, any> = Object.fromEntries(
  LADDER_KEYS.map((k) => [k, []]),
);
export const OFFER: any = {
  name: "",
  line: "",
  foundingBadge: "",
  builds: [] as string[],
  separateValue: { totalUsdMonth: 0, coursesUsdMonth: 0, cloudUsdMonth: 0 },
};
