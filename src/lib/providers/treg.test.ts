import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

process.env.TREG_API_KEY = "test-token"; // REST path; the CLI fallback is never exercised offline
process.env.TREG_MAX_COST_USD = "0.001";
const { treg, TOOL } = await import("./treg.ts");

type Call = { url: string; init: RequestInit };
let calls: Call[] = [];
let queue: Response[] = [];
const res = (status: number, body: unknown, micro?: number) =>
  new Response(JSON.stringify(body), { status, headers: micro == null ? {} : { "x-treg-cost-micro": String(micro) } });

beforeEach(() => {
  calls = []; queue = [];
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const r = queue.shift();
    if (!r) throw new Error("unexpected fetch");
    return r;
  }) as typeof fetch;
});

test("success: email from the response, cost from the header, headers and body as treg expects", async () => {
  // live Pro-route shape (2026-12-22): output carries email + verified, no names; raw and _treg ride along
  queue.push(res(200, { output: { email: "jane@acme.com", verified: true }, raw: { data: {}, meta: {} }, _treg: { http_status: 200, charged_micro: 4990 } }, 4990));
  const h = await treg.emailFromLinkedin({ linkedin: "https://www.linkedin.com/in/janedoe" }, "run1:janedoe");
  assert.equal(h.ok, true);
  assert.equal(h.values.email, "jane@acme.com");
  assert.equal(h.values.verified, true);
  assert.equal(h.values.first_name, null);
  assert.equal(h.usd, 0.00499);
  assert.equal(h.tool, TOOL);
  assert.match(h.key, /^run1:janedoe:treg\.people\.email\.find:[0-9a-f]{12}$/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `https://treg.to/call/${TOOL}:free`);
  const headers = calls[0].init.headers as Record<string, string>;
  assert.equal(headers["X-Treg-Token"], "test-token");
  assert.equal(headers["X-Treg-Route-Max-Cost"], "0.001");
  assert.deepEqual(JSON.parse(String(calls[0].init.body)), { linkedin_url: "https://www.linkedin.com/in/janedoe" });
  // the same lookup again in this process is a free replay, not a second call
  const again = await treg.emailFromLinkedin({ linkedin: "https://www.linkedin.com/in/janedoe" }, "run1:janedoe");
  assert.equal(again.usd, 0); assert.equal(again.values.email, "jane@acme.com"); assert.equal(calls.length, 1);
});

test("miss: null email is ok=false and costs nothing; name+domain sends full_name", async () => {
  queue.push(res(200, { output: { email: null } }, 0));
  const h = await treg.emailFromNameDomain({ first_name: "Jane", last_name: "Doe", domain: "acme.com" }, "run1:miss");
  assert.equal(h.ok, false); assert.equal(h.usd, 0); assert.equal(h.tool, TOOL); assert.equal(h.values.verified, null);
  assert.deepEqual(JSON.parse(String(calls[0].init.body)), { domain: "acme.com", full_name: "Jane Doe" });
});

test("free-tier success: a charge of 0 is recorded as 0, not the fallback price", async () => {
  queue.push(res(200, { output: { email: "f@ree.io" } }, 0));
  const h = await treg.emailFromLinkedin({ linkedin: "https://www.linkedin.com/in/free" }, "run1:free");
  assert.equal(h.ok, true); assert.equal(h.usd, 0);
  // no cost header at all on a hit: fall back to the catalog average so the ledger never under-records
  queue.push(res(200, { output: { email: "n@ohdr.io" } }));
  const h2 = await treg.emailFromLinkedin({ linkedin: "https://www.linkedin.com/in/nohdr" }, "run1:nohdr");
  assert.equal(h2.usd, 0.00499);
});

test("429 then success: retried once", async () => {
  queue.push(res(429, { error: "slow down" }), res(200, { output: { email: "a@b.co" } }, 990));
  const h = await treg.emailFromLinkedin({ linkedin: "https://www.linkedin.com/in/retry" }, "run1:retry");
  assert.equal(calls.length, 2); assert.equal(h.ok, true); assert.equal(h.usd, 0.00099);
});

test("4xx: a miss with the status kept on the tool name, no charge", async () => {
  queue.push(res(422, { error: "linkedin_url: not a url" }));
  const h = await treg.emailFromLinkedin({ linkedin: "nope" }, "run1:bad");
  assert.equal(h.ok, false); assert.equal(h.usd, 0); assert.equal(calls.length, 1);
  assert.match(h.tool, /^treg\.people\.email\.find:422 linkedin_url/);
});

test("accept_all on the Pro route: verified=false, still a hit", async () => {
  queue.push(res(200, { output: { email: "c@atch.all", verified: false } }, 4990));
  const h = await treg.emailFromNameDomain({ first_name: "C", last_name: "Atch", domain: "atch.all" }, "run1:catchall");
  assert.equal(h.ok, true); assert.equal(h.values.verified, false); assert.equal(h.usd, 0.00499);
});

test("TREG_SKIP_FREE=1 goes straight to the paid id", async () => {
  process.env.TREG_SKIP_FREE = "1";
  try {
    queue.push(res(200, { output: { email: "s@kip.io", verified: true } }, 4990));
    await treg.emailFromLinkedin({ linkedin: "https://www.linkedin.com/in/skipfree" }, "run1:skipfree");
    assert.equal(calls.length, 1); assert.equal(calls[0].url, `https://treg.to/call/${TOOL}`);
  } finally { delete process.env.TREG_SKIP_FREE; }
});

test("free allowance gone (402) falls through to the paid id", async () => {
  queue.push(res(402, { error: "daily free used up" }), res(200, { output: { email: "p@q.io" } }, 990));
  const h = await treg.emailFromLinkedin({ linkedin: "https://www.linkedin.com/in/paid" }, "run1:paid");
  assert.equal(calls[0].url, `https://treg.to/call/${TOOL}:free`);
  assert.equal(calls[1].url, `https://treg.to/call/${TOOL}`);
  assert.equal(h.ok, true);
});
