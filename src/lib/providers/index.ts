import type { EnrichProvider } from "./types.ts";
import { deepline } from "./deepline.ts";
import { treg } from "./treg.ts";

// Add your own: write providers/<name>.ts implementing EnrichProvider and register it here.
// treg = emails via treg, everything else via Deepline. deepline = Deepline for every call (the pre-treg setup).
const PROVIDERS: Record<string, EnrichProvider> = { treg, deepline };

const name = process.env.ENRICH_PROVIDER ?? "treg";
export const provider: EnrichProvider = PROVIDERS[name] ?? (() => { throw new Error(`unknown ENRICH_PROVIDER "${name}"; known: ${Object.keys(PROVIDERS).join(", ")}`); })();
export type { EnrichProvider, Hit, Found, Firmographics, Activity } from "./types.ts";
