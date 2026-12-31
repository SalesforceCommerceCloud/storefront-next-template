# GraphQL security

> [!IMPORTANT]
> Requires `SFDC_EXT_GRAPHQL_SCHEMA`. The public GraphQL endpoint requires `SFDC_EXT_GRAPHQL_TRANSPORT_HTTP`. The independent `SFDC_EXT_AUTH_SESSIONS` extension protects `/api/v1/sessions`. The protections of `/api/graphql-remote` also require `SFDC_EXT_GRAPHQL_TRANSPORT_REMOTE`.

This page shows which protection acts at which stage of a request, which threat each protection answers, and what the defaults leave to you. Default values are in [Defaults and limits](./README-GRAPHQL.md#defaults-and-limits). The how-to steps are in [README-GRAPHQL-CUSTOMIZATION.md](./README-GRAPHQL-CUSTOMIZATION.md). This page links to both and adds only how the request-size caps are derived.

The endpoints are reference code that you own. The defaults suit a first deployment. Before you ship, review each row in the tables against your traffic.

## Where each protection acts

A request passes through these stages from top to bottom. A request that's rejected at a stage costs nothing at later stages, so the earlier a limit acts, the cheaper the rejection. The guard runs before Yoga. Yoga runs the CORS, body, persisted-operation, mutation-guard, and content-type-guard checks. The engine runs the rest.

| Stage | Protection | Change it |
|-------|------------|-----------|
| Guard | Cookie sessions on `/api/graphql` refused; bearer token decoded; `401` for an unusable token | [Who is the caller](./README-GRAPHQL.md#who-is-the-caller) |
| CORS | No CORS headers by default | [Allow another origin](./README-GRAPHQL-CUSTOMIZATION.md#how-do-i-allow-another-origin) |
| Body | Size cap (`DEFAULT_MAX_REQUEST_BODY_BYTES`): a declared `Content-Length` over the cap gets a 413 response immediately, and a chunked body gets one when it passes the cap | [Limits and defaults](./README-GRAPHQL-CUSTOMIZATION.md#how-do-i-change-the-limits-and-defaults) |
| Persisted operations (optional) | Only listed documents run; document text from the client is rejected. A listed document is looked up by ID, and its stored text is parsed, so the token cap applies to it | [Lock the BFF](./README-GRAPHQL-CUSTOMIZATION.md#how-do-i-lock-the-bff-to-my-operations) |
| Parse | Token cap and source length cap, answered with a syntax error (`DEFAULT_MAX_PARSE_TOKENS`, `DEFAULT_MAX_SOURCE_LENGTH`) | [Limits and defaults](./README-GRAPHQL-CUSTOMIZATION.md#how-do-i-change-the-limits-and-defaults) |
| Validation rules | Depth, alias and field limits; the `__schema` / `__type` budget; mutation rules; at most `DEFAULT_MAX_VALIDATION_ERRORS` errors reported, then validation stops (variable errors: `DEFAULT_MAX_COERCION_ERRORS`) | [Rules vs middleware](./README-GRAPHQL-CUSTOMIZATION.md#rules-vs-middleware) |
| Mutation guard | A mutation needs a same-origin browser request, an allowed origin, or a bearer token, and a body of an allowed content type. The guard runs after the document parses and validates | [Allow another origin](./README-GRAPHQL-CUSTOMIZATION.md#how-do-i-allow-another-origin) |
| Content-type guard | Any other operation in a body whose content type isn't in `DEFAULT_ALLOWED_CONTENT_TYPES` (JSON by default) is refused with `CONTENT_TYPE_UNSUPPORTED` (415). The guard runs after the mutation guard, once the document parses and validates | [Request methods and content types](#request-methods-and-content-types) |
| Operation middleware | Upstream call cap; deadline; logging; tracing | [Cap upstream calls](./README-GRAPHQL-CUSTOMIZATION.md#how-do-i-cap-upstream-calls-per-request) |
| Field middleware and resolvers | Authorization per field or per operation; your own checks | [Authorization and locking](./README-GRAPHQL-CUSTOMIZATION.md#authorization-and-locking) |
| Response | Errors masked; `Cache-Control: no-store`; response headers allowlisted | [Restrict headers](./README-GRAPHQL-CUSTOMIZATION.md#how-do-i-restrict-headers) |

In-process `execute()` skips the guard and the CORS, body, persisted-operation, parse, content-type-guard, and mutation-guard stages. It has no request, and it runs documents that are built at build time. Rules and middleware apply to both transports.

The [executor](./README-GRAPHQL-EXECUTE.md) at `/api/graphql-remote` requires [platform service authentication](./README-GRAPHQL-DEPLOYMENT.md#service-authentication). Enabling `SFDC_EXT_GRAPHQL_TRANSPORT_REMOTE` exposes the route. Deselect it for HTTP-only deployments. The guard requires a shopper bearer token or a guest session whose signed USID the BFF verifies against the site. GraphQL rules and limits apply and introspection is disabled. Responses can contain tokens. Use TLS and keep responses out of logs and browsers.

## Threats and the layer that answers them

| Threat | Answered by | Not covered | Reference |
|--------|-------------|-------------|-----------|
| A huge body or document exhausts server memory while it's parsed | Body cap, then token cap. Rules run after parsing, so they can't bound this | A body under the cap that is still expensive to answer: see the next row | [API4], [CWE-770]; the caps themselves are our own |
| A small document that is expensive to run (deep nesting, many aliases, many fields) | Depth, alias and field rules, before anything executes | Cost that depends on variables: the catalog queries cap their argument values (next row), other resolvers don't | [Cheat Sheet]: Query Limiting; [GraphQL.org]: Depth limiting |
| A small document with large argument values (a `limit` of thousands, a list of thousands of ids) makes SCAPI do disproportionate work | Argument caps in the catalog resolvers (`ARGUMENT_LIMITS`): over-cap values fail with `BAD_USER_INPUT` before any SCAPI call | Arguments of resolvers you add: bound them the same way ([how-to](./README-GRAPHQL-CUSTOMIZATION.md#how-do-i-change-the-limits-and-defaults)) | [API4]; the id, length, `inventoryIds`, `q`, `sort` and refinement caps follow SCAPI's documented bounds, the others are the BFF's own |
| Repeated `__schema` / `__type` roots multiply large responses | The introspection budget. `/api/graphql` serves no introspection at all | Anything else that repeats a large selection: set `maxFieldCount` for your schema | [Cheat Sheet]: Introspection + GraphiQL; the budget is our own |
| One request fans out to many SCAPI calls | Upstream call cap | Slow calls: bounded by the deadline in the next row | [API4]; [Cheat Sheet]: Query Cost Analysis |
| A slow request holds a connection and its upstream work | `createOperationDeadline`: `MRT_REQUEST_TIMEOUT` (else 16 seconds) per operation | A mutation that the deadline stops may already have changed state upstream | [API4]; [Cheat Sheet]: Timeouts |
| Incremental delivery holds connections or triggers extra SCAPI requests | Four `@defer` uses and one `@stream` use per operation, plus the shared upstream call budget | One stream may still yield many items. Bound list sizes | [API4] |
| A cross-site page makes a browser send a mutation | Cookie sessions refused on `/api/graphql`; origin check and allowed-content-type requirement for mutations | In-process `execute()` and other `POST` routes: [Defaults and limits](./README-GRAPHQL.md#defaults-and-limits) lists the checks they need | [CWE-352] |
| A session-changing mutation sent together with other root fields | `exclusive` in `createMutationRules` | Rate of attempts: see [What the defaults do not cover](#what-the-defaults-do-not-cover) | Our own |
| Arbitrary documents from the internet | Persisted operations, when your clients are your own | Off by default | [GraphQL.org]: Trusted documents |
| Probing the schema for field and type names through validation errors | `/api/graphql` omits the "Did you mean" suggestions from validation and variable errors; the explorer keeps them | Names a client already knows, and anything your own resolvers put in a message | [Cheat Sheet]: Introspection + GraphiQL; [API8] |
| Leaking internals through errors or caches | Masked errors, `no-store`, header allowlists | Messages your own resolvers put in `GraphQLError` | [Cheat Sheet]: Don't Return Excessive Errors; [API8]; [CWE-209] |

## Request methods and content types

| Request | Answer |
|---------|--------|
| `POST`, a type in `DEFAULT_ALLOWED_CONTENT_TYPES` (`application/json` and `application/graphql+json` by default) | Queries and mutations |
| `POST`, form-encoded or `application/graphql` (any parsed type outside the list) | Once the document parses and validates: a mutation gets 403 `MUTATION_ORIGIN_FORBIDDEN` unless it comes from an allowed origin or carries a bearer token, and then 415 `MUTATION_CONTENT_TYPE_UNSUPPORTED`; anything else gets 415 `CONTENT_TYPE_UNSUPPORTED`. A document that fails parsing or validation gets that error instead |
| `POST`, any other body (plain text, `application/graphql-response+json`, none) | 415 with an empty body, from Yoga |
| `GET` with `query` | Queries only; a mutation by `GET` gets 405. The response is `no-store`, so no shared cache keeps it |
| `QUERY` | Handled like a `POST`: the body rules above apply |
| Any other method | 405 |

A page on any origin can make a visitor's browser send a form-encoded `POST` without a preflight request, which is why the endpoint refuses it. A `GET` query is the same kind of request. If the endpoint accepts the visitor's cookie session (a cookie that's valid for the site), a cross-site page can trigger a query that you add and that has side effects. Keep custom queries free of side effects (put side effects in mutations), and keep `security.graphql.allowCookieSessions` off unless the browser itself calls the endpoint.

`DEFAULT_ALLOWED_CONTENT_TYPES` in `src/graphql/config.server.ts` sets the body types that the endpoint accepts for both queries and mutations. You can narrow or restore only the types that Yoga parses (`application/json`, `application/graphql+json`, `application/graphql`, form-encoded). Any other type gets Yoga's empty 415 before the guard runs. Entries are bare media types such as `application/json`. Wildcards, parameters, and an empty list throw an error at startup.

`createOperationLogging` writes operation names to the log. It cuts each name at `DEFAULT_MAX_LOGGED_OPERATION_NAME_LENGTH` (64 characters, set in `config.server.ts`) and ends a cut name with `...`. It replaces anything other than letters, digits, and `_` with `?`. The guard rejection warning logs only the rejection `code` and `status`, never the origin or content type, which the caller controls.

## How the numbers fit together

The limits act in sequence: body (bytes) → parse (tokens, characters) → validation (depth, aliases, fields, incremental directives) → middleware (upstream calls). Each limit catches what the previous limit can't see:

- Comments and whitespace cost no tokens, so the source length cap bounds a document that's padded with them, and the token cap bounds dense documents. The body cap bounds the variables JSON of a `POST`, which the parser doesn't see. A `GET` has no body. The source length cap bounds its document, and only the URL length limit of your server or CDN bounds its `variables` and `extensions`.
- A field with arguments costs several tokens, so the field limit doesn't bound tokens.

The body, token, source length and field limits are sized together:

| Limit | Default | Derived from |
|---|---|---|
| Body | 10,000 bytes | A typical request is a few KB at most, so this covers it and leaves room for your own fields. You can change it |
| Tokens | 2,000 | What the body holds at the density of typical operations (about 5 bytes per token) |
| Source length | 10,000 characters | A `POST` document can't be longer than its body, so the limit acts only on a `GET` and on a body limit that you raise |
| Fields | 1,000 | A backstop for documents of bare fields: 2,000 tokens hold at most 2,000 of them, while typical operations (3 to 7 tokens per field, arguments included) reach the token limit first |

The constants are independent in code. To allow larger operations, raise them in the same proportion.

The introspection budget is separate. The standard introspection query is fixed by graphql-js and doesn't grow with your schema or your app, so its limits sit just above it and don't follow the operation limits. It also fits under the body and token limits in the preceding table.

To size the caps for your own operations, parse your largest operation with `parse(document, { maxLexicalTokens: N })` from `graphql`. The call throws an error when the document has more than `N` tokens, so lower `N` until it fails. Size the characters the same way with `maxSourceLength`.

### Incremental delivery

Configure these independent limits under `operation` in `DEFAULT_GRAPHQL_RULES` in `graphql/config.server.ts`.

| Setting | Default | Counts |
| --- | --- | --- |
| `maxStreamCount` | 1 | Only `@stream` |
| `maxDeferCount` | 4 | Only `@defer` |

Omit any limit to leave that check off. Zero disallows the directives it counts. An operation can use all four deferrals and one stream together. The engine counts conditional directives even when disabled and charges fragment contents once per spread. All limits apply to every operation, including mutations when `createMutationRules({ allowIncremental: true })` lifts the separate mutation prohibition.

The storefront ships no production query requiring incremental delivery. Four deferrals accommodate a few independent page sections. A single streamed list can produce many patches, so the default allows one stream. These are conservative starting values. Check custom queries before upgrading. Depth, aliases and fields include later selections. All parts share the upstream call budget, including a wider product lookup for deferred fields. The default operation deadline covers the entire response.

The directive count cannot bound response time or patch count. A directive below a list can run for every item, and `initialCount` only controls how many items arrive initially. Limit pagination at the resolver and pass the operation signal to upstream clients so cancellation can stop outstanding work.

OAuth token and revoke routes reject browser requests and non-form bodies, and authorization validates the client and exact redirect URI. See [OAuth](./README-GRAPHQL-OAUTH.md).

## Production setup

1. [Lock the BFF to your persisted operations](./README-GRAPHQL-CUSTOMIZATION.md#how-do-i-lock-the-bff-to-my-operations) if only your own clients call it. The BFF then rejects unlisted documents, but the parse-stage limits still apply to listed documents.
2. Keep `DEFAULT_OPERATION_DEADLINE_MS` below the request time limit of where you deploy.
3. Run the checklist in [Before you ship](./README-GRAPHQL.md#before-you-ship).

## What the defaults do not cover

- **Variables.** Rules see the document, not its variables. The catalog queries bound their own argument values (`ARGUMENT_LIMITS`). For any resolver that you add, bound the list and paging arguments in the resolver or in operation middleware.
- **Response size.** No default limit caps the size of a response.
- **Bearer tokens.** The guard decodes the claims and doesn't verify the signature, but SCAPI verifies the token on each call. Don't authorize an action from the claims alone.
- **Rate of requests and sign-in attempts.** `/api/graphql`, the optional `/api/v1/sessions` routes, and `/api/v1/oauth` have no built-in rate limit or bot check. Apply rate limiting and bot control per route at your CDN or WAF.
- **Your own fields.** A field that you add inherits the preceding limits and nothing more. Authorization, input validation, and error messages are your responsibility. See [How do I add a field?](./README-GRAPHQL-CUSTOMIZATION.md#how-do-i-add-a-field).

## Sources

- [OWASP GraphQL Cheat Sheet][Cheat Sheet]
- [OWASP Unrestricted Resource Consumption][API4]
- [OWASP Security Misconfiguration][API8]
- [GraphQL.org: Security][GraphQL.org]
- [CWE-770 Allocation of Resources Without Limits or Throttling][CWE-770]
- [CWE-352 Cross-Site Request Forgery][CWE-352]
- [CWE-209 Error Message Containing Sensitive Information][CWE-209]

No source names a limit on bytes, tokens, or characters of a document, or a budget for introspection on a GraphiQL page. Those values and their ordering are our own.

## Related

- [README-GRAPHQL.md](./README-GRAPHQL.md): defaults and limits, troubleshooting, checklist
- [README-GRAPHQL-CUSTOMIZATION.md](./README-GRAPHQL-CUSTOMIZATION.md): limits, rules, middleware, persisted operations
- [README-GRAPHQL-AUTH.md](./README-GRAPHQL-AUTH.md): GraphQL bearer and cookie authentication
- [README-GRAPHQL-DEPLOYMENT.md](./README-GRAPHQL-DEPLOYMENT.md): where the endpoints run
- [README-SECURITY-HEADERS.md](./README-SECURITY-HEADERS.md): the response headers around the BFF

[Cheat Sheet]: https://cheatsheetseries.owasp.org/cheatsheets/GraphQL_Cheat_Sheet.html
[API4]: https://owasp.org/API-Security/editions/2023/en/0xa4-unrestricted-resource-consumption/
[API8]: https://owasp.org/API-Security/editions/2023/en/0xa8-security-misconfiguration/
[GraphQL.org]: https://graphql.org/learn/security/
[CWE-770]: https://cwe.mitre.org/data/definitions/770.html
[CWE-352]: https://cwe.mitre.org/data/definitions/352.html
[CWE-209]: https://cwe.mitre.org/data/definitions/209.html
