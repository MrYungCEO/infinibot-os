/** Shared shapes for the Workspace Library (`ib-library/library.json` in the user's app). */

export type LibraryAnchor = {
  mode: "start" | "end" | "before" | "after";
  /** CSS selector of a page element (before / after). */
  selector?: string;
};

export type LibraryHover = { id: string; role: string };

export type LibraryItem = {
  id: string;
  kind: "component" | "image";
  /** Registry id, e.g. "kit/pricing-table" or "magicui/marquee". */
  component?: string;
  name: string;
  library?: string;
  license?: string;
  licenseClass?: string;
  sourceUrl?: string | null;
  category?: string | null;
  /** Page route ("/", "/about.html"). */
  page: string;
  anchor: LibraryAnchor;
  /** Editable source, relative to ib-library/src. */
  file: string;
  /** Section fills the page width (hero, footer, nav) instead of the centred container. */
  bleed?: boolean;
  entrance?: string | null;
  hover?: LibraryHover | null;
};

/** Motion on one of the app's own elements. */
export type LibraryMotion = {
  id: string;
  page: string;
  selector: string;
  entrance?: string | null;
  hover?: LibraryHover | null;
};

/** Image swap on one of the app's own elements when its source could not be edited directly. */
export type LibraryMediaSwap = {
  id: string;
  page: string;
  selector: string;
  src: string;
  alt: string;
};

export type LibraryCredit = {
  /** File inside ib-library/media. */
  file: string;
  title: string | null;
  creator: string | null;
  source: string;
  licence: string;
  licenceUrl: string | null;
  landing: string | null;
  /** The licence asks for visible credit (CC BY). */
  required: boolean;
};

export type LibraryTheme = {
  id: string;
  name: string;
  mode: "light" | "dark";
  /** Brand tint (#rrggbb) from "Match my brand". */
  brand?: string | null;
};

export type LibraryManifest = {
  version: 1;
  theme: LibraryTheme | null;
  items: LibraryItem[];
  motions: LibraryMotion[];
  swaps: LibraryMediaSwap[];
  credits: LibraryCredit[];
  /** Entry files (relative) that load the library. */
  entries: string[];
};

export function emptyManifest(): LibraryManifest {
  return { version: 1, theme: null, items: [], motions: [], swaps: [], credits: [], entries: [] };
}

/** Style pack as served by the UI Forge Library API (`/v1/packs`). */
export type StylePack = {
  id: string;
  name: string;
  description: string;
  keywords?: string[];
  bestFor?: string[];
  hoverStyle?: string;
  defaultMode?: "light" | "dark";
  fonts?: Record<string, string>;
  chart?: string[];
  radius?: { tile?: number; card?: number; panel?: number };
  swatches?: Partial<Record<"light" | "dark", Record<string, string>>>;
  preview?: string | null;
  builtin?: boolean;
};
