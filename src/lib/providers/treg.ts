// treg (https://treg.to) runs the email step: name+domain and LinkedIn URL both go to one routed endpoint,
// billed on success only. Everything else (person enrich, ICP company lookups, LinkedIn activity) stays on Deepline.
// Shapes from `treg catalog get treg.people.email.find` and a paid Pro-route check (2026-12-22):
// 200 body is {output: {email, verified}, raw, _treg}; a miss is output.email == null.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import type { EnrichProvider, Hit, Found } from "./types.ts";
import { deepline } from "./deepline.ts";

export const TOOL = "treg.people.email.find";
/** Measured Pro-route charge per found email (2026-12-22, $4.99/1K). Only used when a 200 carries no cost header. */
const FALLBACK_USD = 0.00499;
/** Ceiling per call, sent as X-Treg-Route-Max-Cost; treg answers 402 instead of charging more. */
const maxCost = () => process.env.TREG_MAX_COST_USD ?? "0.01";
/** TREG_SKIP_FREE=1 goes straight to the paid id (a run past the 30-a-day allowance, or a paid-route check). */
const firstId = () => (process.env.TREG_SKIP_FREE === "1" ? TOOL : `${TOOL}:free`);

const toolKey = (scope: string, input: Record<string, unknown>) =>
  `${scope}:${TOOL}:${createHash("sha1").update(JSON.stringify(input)).digest("hex").slice(0, 12)}`;

/** usd is null when treg sent no charge at all (not the same as a charge of 0 on a free call) */
type Res = { status: number; body: any; usd: number | null };

/** One HTTP call. REST with TREG_API_KEY (deploys); the signed-in `treg` CLI otherwise (local runs). */
async function request(id: string, params: Record<string, unknown>): Promise<Res> {
  const token = process.env.TREG_API_KEY;
  if (!token) {
    const out = execFileSync("treg", ["--json", "call", id, "--method", "POST", "-H", `X-Treg-Route-Max-Cost: ${maxCost()}`, "--data", JSON.stringify(params)], { encoding: "utf8", timeout: 180_000, stdio: ["ignore", "pipe", "ignore"] });
    const j = JSON.parse(out);
    const micro = j._treg?.charged_micro;
    return { status: j._treg?.http_status ?? 0, body: j.result, usd: micro == null ? null : micro / 1e6 };
  }
  const r = await fetch(`https://treg.to/call/${id}`, {
    method: "POST",
    headers: { "X-Treg-Token": token, "Content-Type": "application/json", "X-Treg-Route-Max-Cost": maxCost() },
    body: JSON.stringify(params),
  });
  const text = await r.text();
  let body: any = null;
  try { body = JSON.parse(text); } catch { body = { error: text.slice(0, 300) }; }
  const micro = r.headers.get("x-treg-cost-micro");
  return { status: r.status, body, usd: micro == null ? null : Number(micro) / 1e6 };
}

/** Retry once on 429/5xx/network error; `:free` first, the paid id when the free allowance answers 402. */
async function find(params: Record<string, unknown>, id = firstId(), retried = false): Promise<Res> {
  let res: Res;
  try { res = await request(id, params); }
  catch (e) { if (retried) throw e; await new Promise((r) => setTimeout(r, 2000)); return find(params, id, true); }
  if ((res.status === 429 || res.status >= 500) && !retried) { await new Promise((r) => setTimeout(r, 2000)); return find(params, id, true); }
  if (res.status === 402 && id.endsWith(":free")) return find(params, TOOL, retried);
  return res;
}

// ponytail: in-process memo; the pipeline runs the same lookup twice per person and treg has no free replay by key
const seen = new Map<string, Hit>();

async function call(params: Record<string, unknown>, scope: string): Promise<Hit> {
  const key = toolKey(scope, params);
  const hit = seen.get(key);
  if (hit) return { ...hit, usd: 0 };
  const res = await find(params);
  const out = res.body?.output ?? res.body?.result?.output ?? {};
  // Pro route: output.verified is true only when the check said valid (accept_all comes back false, still billed)
  const values: Found = res.status === 200 ? { email: out.email ?? null, verified: out.verified ?? null, first_name: out.first_name ?? null, last_name: out.last_name ?? null } : {};
  const ok = !!values.email;
  // a 4xx is a miss; the status lands in contacts.tools_used so a rep can see why
  const err = res.status === 200 ? "" : `:${res.status || "error"} ${String(res.body?.error ?? res.body?.detail ?? "").slice(0, 80)}`.trimEnd();
  const h: Hit = { ok, usd: res.usd ?? (ok ? FALLBACK_USD : 0), tool: TOOL + err, key, values };
  if (res.status === 200) seen.set(key, h);
  return h;
}

export const treg: EnrichProvider = {
  ...deepline,
  emailFromNameDomain: (p, scope) => call({ domain: p.domain, full_name: `${p.first_name} ${p.last_name}`.trim() }, scope),
  emailFromLinkedin: (p, scope) => call({ linkedin_url: p.linkedin }, scope),
};
