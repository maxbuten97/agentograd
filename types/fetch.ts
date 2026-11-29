/**
 * What the programs need of `fetch` where they are handed one (server/weather.ts, server/mailroom.ts,
 * server/setup.ts): they ask an address — with a method, headers, a text, a signal that ends the
 * waiting, as needed — and read of the answer whether it is a good one, its status, and what it holds
 * as JSON.
 *
 * The `fetch` of Node is such a function (it takes more and gives more). So is a function of a test
 * that plays the other side: said this narrowly, it needs to pretend nothing it is not asked for.
 */

export interface FetchOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
}

export interface FetchAnswer {
  ok: boolean;
  status: number;
  /** what the answer holds, read as JSON: whatever the other side sent, so nothing is known of it */
  json(): Promise<unknown>;
}

export type Fetch = (url: string, options?: FetchOptions) => Promise<FetchAnswer>;
