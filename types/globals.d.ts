// Shared worker types.
//
// The panel passes plain JSON objects between modules (config, users, node
// options), so a single record alias keeps those flows readable while the
// concrete worker types (Request, Response, D1Database...) come from
// @cloudflare/workers-types.

/** A JSON-like object with unknown keys. */
declare type MiliRecord = Record<string, any>;

/** Worker bindings: D1, KV and the optional secrets set in the dashboard. */
declare type MiliEnv = MiliRecord;

/** One resolved panel configuration snapshot. */
declare type MiliConfig = MiliRecord;

/** A panel user row after DB parsing. */
declare type MiliUser = MiliRecord;

/** Subscription node metadata produced by the generator. */
declare type MiliNode = MiliRecord;

// `connect` from "cloudflare:sockets" is injected by the bundle header as
// `cfConnect`; the build strips the real import, so declare it here.
declare const cfConnect: (address: any, options?: any) => any;
declare const connect: (address: any, options?: any) => any;
