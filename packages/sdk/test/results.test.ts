/** Reading a Result: state, helpers, and what they refuse to do. */

import { describe, expect, it } from "vitest";

import * as datafuel from "../src/index.js";
import { CrawlPage, isDone, Result } from "../src/models.js";
import { client, completed, Recorder } from "./helpers.js";

describe("Result", () => {
  it("decodes a screenshot", async () => {
    const api = new Recorder(completed(Buffer.from("PNGDATA").toString("base64")));
    const res = await client(api).scrape("https://example.com");
    expect(Buffer.from(res.image).toString()).toBe("PNGDATA");
    expect(res.pending).toBe(false);
  });

  it("refuses to decode a page into noise", async () => {
    const api = new Recorder(completed("<html>not a screenshot</html>"));
    const res = await client(api).scrape("https://example.com");
    expect(() => res.image).toThrow(/not a png or jpeg/);
  });

  it("exposes structured data as text and data", () => {
    const structured = new Result(completed({ a: 1 }));
    expect(structured.data).toEqual({ a: 1 });
    expect(structured.text).toBe('{"a":1}');
    expect(structured.requireData()).toEqual({ a: 1 });
  });

  it("treats a running stub as pending", () => {
    const stub = new Result({ result: { status: "pending" } });
    expect(stub.pending).toBe(true);
    expect(stub.ok).toBe(false);
    expect(() => stub.requireData()).toThrow(datafuel.DataFuelError);
  });

  it("does not call an unavailable job or crawl entry ok", () => {
    const result = { status: "unavailable", error_detail: "the stored result could not be loaded" };
    const entries = [
      new Result({ id: "t1", status: "completed", status_code: 200, credits_used: 1, result }),
      new CrawlPage({
        url: "https://a.test/",
        depth: 1,
        status: "completed",
        credits_used: 1,
        result,
      }),
    ];
    for (const entry of entries) {
      expect(entry.unavailable).toBe(true);
      expect(entry.expired).toBe(false);
      expect(entry.ok).toBe(false);
      expect(entry.pending).toBe(false);
      for (const guard of [() => entry.raiseForStatus(), () => entry.requireData()]) {
        let thrown: unknown;
        try {
          guard();
        } catch (error) {
          thrown = error;
        }
        expect(thrown).toBeInstanceOf(datafuel.ResultUnavailable);
        expect(thrown).not.toBeInstanceOf(datafuel.APIError);
        expect((thrown as Error).message).toBe("the stored result could not be loaded");
      }
    }
  });

  it("names an unavailable entry without a detail", () => {
    const entry = new Result({ status: "completed", result: { status: "unavailable" } });
    expect(() => entry.raiseForStatus()).toThrow(/^result unavailable$/);
  });

  it.each([
    ["completed", true],
    ["completed_with_errors", true],
    ["failed", true],
    ["cancelled", true],
    ["processing", false],
    ["pending", false],
    ["something_new", false],
  ])("treats %s as terminal=%s", (status, done) => {
    expect(isDone(status)).toBe(done);
  });
});
