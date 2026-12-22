import { describe, it, expect } from "vitest";
import { BexioClient } from "../../bexio-client.js";
import { handlers } from "./handlers.js";

/**
 * Bexio's v4.0 list endpoints (expenses, purchase/bills, purchase/outgoing-payments)
 * page with `page` + `limit` and answer `{ data, paging }`. They silently ignore
 * `offset` and return page 1 again (verified against the live API on 2026-12-22).
 * The tools expose `limit`/`offset`, so without translation every call with an
 * offset repeats the first page and records past `limit` are never reachable.
 *
 * The fake below behaves like the live API: it ignores `offset` entirely.
 */

type Row = { id: string };

const ROWS: Row[] = Array.from({ length: 92 }, (_, i) => ({ id: `row-${i + 1}` }));

function fakeV4Client(rows: Row[], expectedEndpoint: string) {
  const client = new BexioClient({ apiToken: "test" } as never);
  const queries: Array<Record<string, unknown>> = [];
  // makeVersionedRequest is private; replace it on the instance to stand in for the HTTP layer.
  Reflect.set(client, "makeVersionedRequest", async (
    version: string,
    method: string,
    endpoint: string,
    params?: Record<string, unknown>
  ) => {
    expect(version).toBe("4.0");
    expect(method).toBe("GET");
    expect(endpoint).toBe(expectedEndpoint);
    const q = params ?? {};
    queries.push(q);
    const size = (q["limit"] as number) ?? 50;
    const page = (q["page"] as number) ?? 1;
    const start = (page - 1) * size;
    return {
      data: rows.slice(start, start + size),
      paging: {
        page,
        page_size: size,
        page_count: Math.ceil(rows.length / size),
        item_count: rows.length,
      },
    };
  });
  return { client, queries };
}

type Page = { data: Row[]; paging: { item_count: number } };

function isPage(value: unknown): value is Page {
  return (
    typeof value === "object" &&
    value !== null &&
    "data" in value &&
    Array.isArray(value.data) &&
    "paging" in value
  );
}

function page(result: unknown): Page {
  if (!isPage(result)) throw new Error(`expected { data, paging }, got ${JSON.stringify(result)}`);
  return result;
}

function ids(result: unknown): string[] {
  return page(result).data.map((r) => r.id);
}

describe("v4 list endpoints translate offset into page", () => {
  it("list_expenses with an offset on a page boundary returns the next page", async () => {
    const { client } = fakeV4Client(ROWS, "expenses");
    const result = await handlers.list_expenses(client, { limit: 50, offset: 50 });
    expect(ids(result)).toEqual(ROWS.slice(50, 92).map((r) => r.id));
  });

  it("list_expenses with an offset inside a page returns exactly limit rows from offset", async () => {
    const { client } = fakeV4Client(ROWS, "expenses");
    const result = await handlers.list_expenses(client, { limit: 20, offset: 30 });
    expect(ids(result)).toEqual(ROWS.slice(30, 50).map((r) => r.id));
  });

  it("list_expenses keeps the paging totals so callers can check completeness", async () => {
    const { client } = fakeV4Client(ROWS, "expenses");
    const result = await handlers.list_expenses(client, { limit: 50, offset: 50 });
    expect(page(result).paging.item_count).toBe(92);
  });

  it("list_expenses past the last row returns no rows instead of page 1", async () => {
    const { client } = fakeV4Client(ROWS, "expenses");
    const result = await handlers.list_expenses(client, { limit: 50, offset: 100 });
    expect(ids(result)).toEqual([]);
  });

  it("never sends offset, which Bexio v4 would ignore", async () => {
    const { client, queries } = fakeV4Client(ROWS, "expenses");
    await handlers.list_expenses(client, { limit: 20, offset: 30 });
    expect(queries.every((q) => !("offset" in q))).toBe(true);
  });

  it("list_bills pages the same way", async () => {
    const { client } = fakeV4Client(ROWS, "purchase/bills");
    const result = await handlers.list_bills(client, { limit: 10, offset: 10 });
    expect(ids(result)).toEqual(ROWS.slice(10, 20).map((r) => r.id));
  });

  it("search_bills pages and keeps its filter parameters", async () => {
    const { client, queries } = fakeV4Client(ROWS, "purchase/bills");
    const result = await handlers.search_bills(client, {
      criteria: [{ field: "status", value: "BOOKED" }],
      limit: 10,
      offset: 20,
    });
    expect(ids(result)).toEqual(ROWS.slice(20, 30).map((r) => r.id));
    expect(queries.every((q) => q["status"] === "BOOKED")).toBe(true);
  });

  it("list_outgoing_payments pages and keeps bill_id", async () => {
    const { client, queries } = fakeV4Client(ROWS, "purchase/outgoing-payments");
    const result = await handlers.list_outgoing_payments(client, {
      bill_id: "bill-1",
      limit: 5,
      offset: 5,
    });
    expect(ids(result)).toEqual(ROWS.slice(5, 10).map((r) => r.id));
    expect(queries.every((q) => q["bill_id"] === "bill-1")).toBe(true);
  });
});
