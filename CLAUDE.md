# mcp-adopters — notes for Claude

v1.0 (2026-10-13), MIT. Public repo: provider-agnostic in docs and code; the owner's own setup uses treg for emails and Deepline for the rest (since 2026-12-22).

- Run: `npx tsx scripts/run.ts <discover|fetch|reprofile|rank|icp|enrich|activity|report>`. Never bypass `--max-usd` or spend without the owner's go.
- Sources: `repos.json` (seed repos; `discover` regenerates, `curated` entries survive) and `fetch --source builders`
  (GH Archive push/create/release on MCP-named repos owned by someone else). Builder signals never set `maintainer`.
- All logic in `src/lib/`. `src/trigger/*` stay thin wrappers over `pipeline.ts`.
- Enrichment goes through `src/lib/providers/` (`EnrichProvider`: name+domain → email, LinkedIn → email, email/profile → person,
  name/domain → company firmographics, LinkedIn → activity).
  `providers/treg.ts` (default: emails via treg.people.email.find, the rest spread from deepline) and `providers/deepline.ts`; `ENRICH_PROVIDER` selects. Don't name providers in pipeline.ts.
- treg: `:free` id first, 402 falls through to the paid id, `TREG_MAX_COST_USD` per call, `TREG_SKIP_FREE=1` goes straight to the paid id, `_treg.charged_micro` / `x-treg-cost-micro` is the real charge (0 on free calls is a real 0). Pro route 200 is `{output: {email, verified}, raw, _treg}`; measured $0.00499 per found email on 2026-12-22, accept_all billed the same with `verified: false`. No TREG_API_KEY locally: the signed-in `treg` CLI is used.
- Qualification rules, rank weights, repo list (`repos.json`, star floor, curated adds), waterfall order, activity thresholds (`activity.ts`) are owner decisions: propose, don't edit silently.
- `icp` only checks companies with a person at rank ≥ `--min-rank` (default 40); unranked people don't count, run `rank` first.
- ICP thresholds live in the owner's `client-profile.yaml` (`icp_hard_filters`), never in code. `icp.ts` reads headcount + countries only.
  ICP is a gate on paid enrichment (`people.icp_fit`, denormalised from `companies`), not a rank weight. Unknown (null) is held, never dropped.
- `companies.key` = `alnum(company_norm)` or `company_domain` when there is no company name (`companyKey` in `icp.ts`).
- Schema changes: `schema.sql` (idempotent), pasted by the owner; the service key can't run DDL.
  Recreate `people_to_enrich` after adding columns to `people` (views freeze `p.*`).
- Provider idempotency keys must hash the tool input (the same lookup runs twice per person).
- `npm test` and `npm run typecheck` must pass before handing over.
- Next: Trigger.dev wiring; company-resolution waterfall (domain lookup fallback) once the ICP unknown tail is large.
