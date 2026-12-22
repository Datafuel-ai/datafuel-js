# @datafuel/sdk

TypeScript client for the [DataFuel](https://datafuel.ai) scraping API. No runtime dependencies, Node 20.3+.

```bash
npm install @datafuel/sdk
```

```ts
import { DataFuel } from "@datafuel/sdk";

const df = new DataFuel(); // or new DataFuel("df_key_..."); reads DATAFUEL_API_KEY

const markdown = await df.markdown("https://example.com");
```

## Authentication

Get a scraping key (`df_key_…`) from your [DataFuel dashboard](https://dashboard.datafuel.ai) and set it as `DATAFUEL_API_KEY`:

```bash
export DATAFUEL_API_KEY=df_key_...
```

`new DataFuel()` reads the variable; `new DataFuel("df_key_...")` takes the key directly. With neither, the first call throws `NoApiKey` before anything is sent. The key goes out in the `X-API-Key` header. Keep it server-side: never ship it in browser or app code. Rotate it with `resetApiKey()`.

## Pick the call

| You have                     | Call                                                    | Waits?        |
| ---------------------------- | ------------------------------------------------------- | ------------- |
| One URL                      | `scrape` / `markdown`                                   | yes           |
| A site, need its URL list    | `map`                                                   | yes           |
| A start URL, need many pages | `crawl`, or `startCrawl` + `waitCrawl` + `crawlPages`   | `crawl` does  |
| A list of known URLs         | `runJob`, or `createJob` + `waitJob` + `jobResults`     | `runJob` does |
| A question for an AI engine  | `ask`                                                   | yes           |
| A Google search              | `search`                                                | yes           |
| Many prompts or searches     | `runAskJob` / `runSearchJob`                            | yes           |
| Earlier jobs, tasks, usage   | `listJobs` / `listTasks` / `analytics` / `transactions` | yes           |
| What a request may contain   | `jsInstructions` / `aiProviders` / `proxyLocations`     | yes           |
| The wall in front of a URL   | `checkProtection`                                       | yes           |
| A job or crawl ending        | `webhook` option, or `createWebhookEndpoint`            | no            |

Start with plain `scrape`. Turn on `jsRendering` only when the page comes back empty: it is slower and costs five times the credits on a Basic proxy. `map` a section before you `crawl` it, it costs one credit and tells you how big it is.

## Scrape

`scrape` calls the [Unlocker API](https://datafuel.ai/scraping/unlocker) for one URL:

```ts
import { DataFuel, Blocked } from "@datafuel/sdk";

const df = new DataFuel();

try {
  const res = await df.scrape("https://shop.example.com/p/42", {
    proxy: { type: "Premium", country: "US" },
    jsRendering: true,
    waitFor: "#price",
    extract: { title: "h1", price: "#price" },
  });
  console.log(res.data); // { title: [...], price: [...] }
} catch (error) {
  if (error instanceof Blocked) {
    // 403/429/503 or an anti-bot wall. Refunded. error.protection names the vendor.
  }
  throw error;
}
```

`Result` carries the metadata next to the content. Read it first:

| Field                    | Meaning                                                           |
| ------------------------ | ----------------------------------------------------------------- |
| `statusCode`             | What the target answered. A 404 still completes and bills.        |
| `finalUrl`, `redirected` | Where the page really came from.                                  |
| `blocked`, `protection`  | The target refused the request. The task failed and was refunded. |
| `creditsUsed`            | Charged for this task, 0 when it failed.                          |

`res.text` returns html or markdown, `res.data` structured output, `res.image` screenshot bytes.

Page options, shared by `scrape`, jobs and crawls: `format` (`html`, `markdown`, `json`, `png`, `jpeg`), `jsRendering`, `waitFor`, `waitForTimeoutMs`, `jsInstructions`, `blockResource` (one resource type or an array, e.g. `["Image", "Font"]`), `mainContentOnly`, `includeImages`, `extract`, `extractRegex`, `template`, `method`, `body`, `contentType`, `headers`, `headerOrder`, `cookies`, `userAgent`, `userAgentType`, `ai`.

`jsInstructions` is an array of single-action objects. They run in the order you list them and an action can repeat:

```ts
await df.scrape(url, {
  jsRendering: true,
  jsInstructions: [
    { fill: ["input[name=q]", "laptops"] },
    { click: "button[type=submit]" },
    { wait_ms: 1000 },
  ],
});
```

The older form, one object keyed by action (`{ click: "#more" }`), still works, but its order is not guaranteed and an action cannot repeat. `df.jsInstructions()` lists the actions.

`proxy` takes `type`, `country`, `city`, `state`, `asn`, and a sticky `sessionId` with `ttl` (seconds) on `scrape`, `map`, URL jobs and crawls. `df.proxyLocations()` and `df.proxyAsns(country)` list what a proxy type can exit from.

## AI after the scrape

Point the page at an LLM with your own key and get structured data back ([LLM-ready extraction](https://datafuel.ai/use-cases/llm-ready-extraction)):

```ts
const res = await df.scrape(url, {
  ai: {
    prompt: "extract the product name and its price",
    format: { name: "string", price: "number" },
    provider: "openai", // required; df.aiProviders() lists the providers and their models
    apiKey: process.env.OPENAI_API_KEY,
  },
});
res.data; // { name: "...", price: ... }
```

Works on `scrape` and on URL jobs. Crawls reject it; the SDK says so before sending. `provider` is required. `model` is optional: leave it out for the provider's default, or pick one of the models `df.aiProviders()` lists; any other value is rejected with `InvalidAttributes`.

## Crawl

The [Crawl API](https://datafuel.ai/scraping/crawl) follows links from a start URL and scrapes the pages it finds:

```ts
const id = await df.startCrawl("https://example.com/docs", {
  maxPages: 200,
  excludePaths: ["\\.pdf$"],
  format: "markdown",
});
const status = await df.waitCrawl(id); // status.stop_reason: max_pages, max_depth_exhausted, ...

for await (const page of df.crawlPages(id)) {
  if (page.pending || !page.ok) continue; // still running, failed (refunded), expired or unavailable
  console.log(page.url, page.depth, page.text.length);
}
```

A page that is not `ok` keeps its metadata. `page.expired` means its body passed the 30-day retention. `page.unavailable` means this results page could not load its body: fetch the results page again (`crawlResults` with the same cursor) and it comes back.

`df.crawl(url, options)` does all three in one call:

```ts
const crawl = await df.crawl("https://example.com/docs", { maxPages: 200 });
console.log(crawl.status.stop_reason, crawl.status.total_cost, crawl.pages.length);
```

Check `stop_reason`: `insufficient_credits` means the crawl ended early. If the wait times out, `WaitTimeout.id` still holds the crawl id — it keeps running and billing server side, so pick it up again with `waitCrawl` and `crawlPages`.

Unset limits use the API defaults: 100 pages, depth 3, 5 pages in flight.

`df.cancelCrawl(id)` stops a crawl: queued pages are refunded, pages in flight finish and bill. `df.cancelJob(id)` does the same for a job. Both throw `JobNotCancellable` once the work has finished.

## Jobs

```ts
const results = await df.runJob(urls, { format: "markdown" });
for (const task of results.tasks) {
  if (!task.ok) continue; // this URL failed, the others did not
  console.log(task.text);
}
```

`sequential: true` runs the URLs one after the other; the default runs them concurrently, bounded by your account's concurrency limit. `runAskJob(prompts, { engine })` and `runSearchJob(queries)` do the same for a batch of prompts or Google searches. A job takes 1 to 10,000 targets; an empty list throws `APIError` with code `MISSING_TARGET`.

`runJob` and `jobResults` return every task, fetching as many result pages as it takes. For a large job, read it a page at a time with `jobResultsPage(id, { cursor, limit })` (default 50, max 100) and pass `nextCursor` back until it is absent. As with crawls, `task.expired` means the body passed its 30-day retention and `task.unavailable` means that results page could not load the body; fetch the results page again to get it.

## Ask and search

`ask` calls the [LLM Scraper API](https://datafuel.ai/scraping/llm-scraper): what ChatGPT, Gemini, Perplexity and the other engines answer to a prompt. `search` calls the [Search API](https://datafuel.ai/scraping/serp): Google results as structured JSON.

```ts
import type { SearchData } from "@datafuel/sdk";

const answer = await df.ask("best CRM for a 10-person team", {
  engine: "perplexity", // openai, gemini, google_ai_mode, perplexity, copilot, duck_ai
  websearch: true,
  country: "us",
});
console.log((answer.data as { text: string }).text);

const duck = await df.ask("best CRM for a 10-person team", {
  engine: "duck_ai",
  model: "claude-haiku-4-5", // default gpt-6-luna
});

const serp = await df.search("best crm", { country: "us", language: "en", page: 2 });
const results = serp.data as SearchData; // parsed results; format "html" or "markdown" for the raw page
console.log(results.organic?.length, results.ai_overview?.text);
```

An answer's `data` is an object with the answer in `text` plus engine-specific fields (`citations` on `duck_ai`); `answer.text` returns it as JSON. `answer.engine` names the engine the task asked for. `model` is accepted with `duck_ai` only (`gpt-6-luna`, `gpt-5.4-mini`, `claude-haiku-4-5`, `mistral-small-2603`, `tinfoil/gpt-oss-120b`, `tinfoil/gemma4-31b`); other engines answer 400. On `duck_ai`, `websearch` only affects the `tinfoil/*` models; other `duck_ai` models ignore it. `followUp` works on `openai` and `perplexity` only: on other engines the task fails and is refunded.

`page` is the number of result pages to return, merged into one `organic` list with running positions (each row's `page` says which page it came from); the other sections come from page 1. It is capped at 10 and costs 10 credits per page. Requested pages that do not come back, e.g. because Google did not serve them, are listed in `data.missing_pages` with the reason in `data.missing_reason`, and are refunded; `data.page` is the last page that came back. Pages 4 and later are loaded the way Google's app loads more results, and Google can answer them with its sign-in wall: those are `sign_in_required`. `search` also takes `location` (or `uule`, or `lat`/`lon` with `radius`), `googleDomain`, `tbs`, `safe`, `cr`, `lr`, `nfpr` and `filter`. Set `device` to `"mobile"` or `"tablet"` for the results Google shows there (default `"desktop"`), with `os: "ios"` for an iPhone or iPad (default `"android"`); phones, Android tablets and iPads with `resolveUrl` get no `total_results`. Set `aiOverview: true` to also get Google's AI overview in `data.ai_overview` (default false). Searches leave through DataFuel's own pool: pick the market with `country` and `language`; `proxyCountry` is accepted but not used yet.

`start` is the result offset of the first page, a multiple of 10 up to 90 (`start: 10, page: 1` is page 2 only), echoed in `data.start`; pages from separate requests can repeat or miss results, so use `page` alone for one consistent list. `resolveUrl: true` resolves Google's `/goto` links to their targets (a few seconds more); without it most results carry only `redirect`.

`df.searchProduct(url, { country: "us" })` reads one Google Shopping product page (`engine: "google_shopping"`): offers, rating, reviews, specifications, variants. `url` is a `/search` link with `ibp=oshop` and `prds`, e.g. from `product_grids`. For a batch, `createSearchJob([], { engine: "google_shopping", urls })`.

`engine: "google_maps"` searches Google Maps: `data.places` holds up to 20 places, `start: 20` gives the next ones. Centre the search with `location` or `lat`/`lon` (otherwise it centres on the capital of `country`) and filter with `zoom`, `minRating`, `openState`, `openOnDay` + `openAtHour` and `minPrice` / `maxPrice`. An empty query with `dataId`, `placeId` or `ludocid` returns that one place in `data.place`. Hotels in a search carry a nightly `price`: `{ value, currency, raw }`. `google_maps_reviews` and `google_maps_photos` take one of those ids and return `reviews` (`sortBy`, `topicId`, `num`, or a query to search inside them) or `photos` (`categoryId`); pass `data.next_page_token` back as `nextPageToken` for the next page.

```ts
import type { MapsData, MapsReviewsData } from "@datafuel/sdk";

const maps = await df.search("coffee", { engine: "google_maps", location: "Austin, Texas" });
const place = (maps.data as MapsData).places?.[0];

const page = await df.search("", {
  engine: "google_maps_reviews",
  dataId: place?.data_id,
  sortBy: "newest",
});
const { reviews, next_page_token } = page.data as MapsReviewsData;
```

Each Maps request costs 10 credits. Options an engine does not use are ignored, `page` and `device` included, and a place with no reviews or photos is refunded. `createSearchJob(queries, { engine: "google_maps" })` runs one Maps search per query; reviews and photos have no job form.

## Webhooks

Pass `webhook` to a job or crawl to get one signed `POST` when it finishes, with counts but no results:

```ts
const id = await df.createJob(urls, {
  webhook: { url: "https://example.com/hooks/datafuel", metadata: { run: "42" } },
});
const { secret } = await df.webhookSecret(); // verify deliveries with any Standard Webhooks library
```

`scrape` takes no webhook. To get one page this way, send it as a one-URL job: `createJob([url], { webhook })`.

To receive every job or crawl event, create an account endpoint. Its own secret is returned only on create and by `rotateWebhookEndpointSecret`, so store it:

```ts
const endpoint = await df.createWebhookEndpoint({
  url: "https://example.com/hooks/datafuel",
  eventTypes: ["crawl.*", "job.failed"],
});
await df.testWebhookEndpoint(endpoint.id);
const { deliveries } = await df.listWebhookDeliveries({
  endpointId: endpoint.id,
  status: "failed",
});
```

`getWebhookEndpoint`, `listWebhookEndpoints`, `updateWebhookEndpoint`, `deleteWebhookEndpoint`, `rotateWebhookSecret`, `rotateWebhookEndpointSecret` and `retryWebhookDelivery` cover the rest. These writes are not retried automatically.

## Map

The [Map API](https://datafuel.ai/scraping/map) lists the URLs of a site without scraping them:

```ts
const site = await df.map("https://example.com", { search: "blog", limit: 500 });
for (const link of site.links) console.log(link.url);
```

An empty `site.links` comes with a `site.reason`. `no_links_on_page` usually means the navigation is rendered client-side.

## Usage and history

```ts
const usage = await df.analytics({ startDate: "2026-09-01", endDate: "2026-09-30" });
console.log(usage.summary.success_rate, usage.summary.avg_credits_per_request);

const { jobs, nextCursor } = await df.listJobs({ type: "crawl", limit: 20 });
const failed = await df.listTasks({ jobId: jobs[0]!.id, status: "failed" });
const history = await df.transactions({ operation: "refund", limit: 50 });
```

`listJobs` and `listTasks` run newest first; pass `nextCursor` back as `cursor` until it is absent. Task items carry no result: call `getTask(id)` for it, or `waitTask(id)` to poll until it is done. Dates are `YYYY-MM-DD` in UTC (a `Date` is sent as its UTC day) and `endDate` is inclusive. `transactions` pages with `page` and `limit`, and its `sums` total each operation over the whole range. In `analytics`, `status_code` 0 means the target never answered (timeout, DNS).

```ts
const credits = await df.balance();
const { plan_balance, payg_balance } = await df.balanceSplit();
```

`balance` is what you can spend. It is made of plan credits and pay-as-you-go credits. Plan credits are spent first; unused ones roll over when the plan renews and expire if it is not renewed. Pay-as-you-go credits come from one-time credit packs (a `purchase` transaction), are spent after plan credits and never expire. Each transaction's `plan_amount` is the part of `amount` that moved plan credits. Plans, packs and the credit cost of each call: [pricing](https://datafuel.ai/pricing).

## Config and health

```ts
await df.capabilities(); // which task types and LLM engines are on
await df.jsInstructions(); // the browser actions jsInstructions accepts
await df.aiProviders(); // the LLM providers and models ai accepts
await df.checkProtection(["https://shop.example.com/"]); // anti-bot vendor per URL, nothing scraped
const health = await df.health({ deep: true }); // health.ok is false while a dependency is down
```

## Errors

```ts
import * as datafuel from "@datafuel/sdk";

try {
  await df.scrape(url);
} catch (error) {
  if (error instanceof datafuel.Blocked) {
    /* subclass of TaskFailed */
  }
  if (error instanceof datafuel.InsufficientCredits) {
    /* top up */
  }
  throw error;
}
```

- `NoApiKey`: no key was passed and `DATAFUEL_API_KEY` is empty. Thrown before any request.
- `APIError`: the API refused the request. `.code` holds the API's error code (typed as `ErrorCode`). Subclasses: `Unauthorized`, `Forbidden`, `InsufficientCredits`, `RateLimited`, `NotFound`, `InvalidAttributes`, `IdempotencyKeyReused`, `JobNotCancellable`, `ResultExpired` (the result is past its 30-day retention; on job and crawl entries, check `task.expired`), `AlreadyExists` (a create collided with an existing task or job; nothing was charged, send it again).
- `ModuleUnavailable`, `EngineUnavailable`: an operator switched a task type or LLM engine off, e.g. during a provider outage. The reason is in the message, nothing is charged, and the SDK does not retry. `df.capabilities()` lists what is on.
- `Unavailable` (503 `SERVICE_UNAVAILABLE`): a dependency is down for a moment. Unlike the two above, the SDK retries it.
- `TaskFailed`, and `Blocked` when the target refused: the API accepted the task but the page could not be scraped. The error carries `.result`, so the envelope is still readable. Failed tasks are refunded.
- `ResultUnavailable`: from `raiseForStatus()` or `requireData()` on a job or crawl entry whose body its results page could not load (`task.unavailable`). Fetch the results page again.
- `WaitTimeout`: a wait ran out of time. `.id` picks the work back up.

Tasks inside a job or a crawl never throw on their own — check `task.ok`, or call `task.raiseForStatus()`.

## Retries and idempotency

Every write carries an `Idempotency-Key`, generated per request unless you pass `idempotencyKey`. That makes retries safe: network errors and 429/502/503/504 answers are retried with backoff, reusing the key, so a retry attaches to the task already running instead of charging twice. Other 4xx errors are never retried, and neither is an aborted request.

The same key is how a synchronous task survives a slow page: when the API answers "still processing", the SDK re-sends the identical request under the identical key until the result is ready or the call's timeout is reached.

A key replays its stored result, failures included. To run a failed scrape again, send a new request rather than the same key.

## Options

```ts
const df = new DataFuel({
  apiKey,
  baseUrl: "https://scraping-api.staging.datafuel.ai/api/v1",
  timeoutMs: 300_000, // null disables the bound
  maxRetries: 4,
  pollIntervalMs: 5_000, // waitJob / waitCrawl
  userAgent: "my-app/1.2",
  fetch: myFetch,
});
```

Keep `timeoutMs` generous: `scrape` waits until the page is ready, which can take minutes with `jsRendering`. Every call also takes its own `timeoutMs` and an `AbortSignal` as `signal`.

If you pass your own `fetch`, leave redirects off. fetch keeps custom headers across a redirect, so a redirect to another host would carry your `X-API-Key` to it. This SDK sends `redirect: "manual"`.

## MCP

To use DataFuel from Claude Code, Cursor, VS Code and other MCP clients instead of from code, run `npx -y @datafuel/mcp init`. See [@datafuel/mcp](https://www.npmjs.com/package/@datafuel/mcp).

## Links

- [DataFuel](https://datafuel.ai): scraping APIs and proxy networks
- [Documentation](https://docs.datafuel.ai): guides and the full API reference
- [Pricing](https://datafuel.ai/pricing)
- [Dashboard](https://dashboard.datafuel.ai): API keys, usage and credits
- [Changelog](https://datafuel.ai/changelog)
- [Use cases](https://datafuel.ai/use-cases), e.g. [AI training data and RAG](https://datafuel.ai/use-cases/ai-training-data-rag) and [price monitoring](https://datafuel.ai/use-cases/price-monitoring)
- [Blog](https://datafuel.ai/blog), e.g. [website to Markdown for LLMs](https://datafuel.ai/blog/website-to-markdown-for-llms)

## License

MIT, see [LICENSE](LICENSE).
