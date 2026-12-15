# GraphQL security

Which protection acts at which stage of a request, which threat each answers, and what the defaults leave to you. Default values live in [Defaults and limits](./README-GRAPHQL.md#defaults-and-limits); the how-tos live in [README-GRAPHQL-CUSTOMIZATION.md](./README-GRAPHQL-CUSTOMIZATION.md). This page links to both and adds only how the request-size caps are derived.

The endpoints are reference code you own. The defaults suit a first deployment; review each row below against your traffic before you ship.

## Where each protection acts

A request passes these stages from top to bottom. A request rejected at a stage costs nothing at the stages after it, so the earlier a limit acts, the cheaper the rejection. The guard runs before Yoga; the CORS, body, persisted-operation, mutation-guard and content-type-guard checks are Yoga's, and the rest run in the engine.

| Stage | Protection | Change it |
|-------|------------|-----------|
| Guard | Cookie sessions on `/api/graphql` refused; bearer token decoded; `401` for an unusable token | [Who is the caller](./README-GRAPHQL.md#who-is-the-caller) |
| CORS | No CORS headers by default | [Allow another origin](./README-GRAPHQL-CUSTOMIZATION.md#how-do-i-allow-another-origin) |
| Body | Size cap (`DEFAULT_MAX_REQUEST_BODY_BYTES`): a declared `Content-Length` over it is answered with 413 up front, a chunked body once it passes the cap | [Limits and defaults](./README-GRAPHQL-CUSTOMIZATION.md#how-do-i-change-the-limits-and-defaults) |
| Persisted operations (optional) | Only listed documents run; document text from the client is rejected. A listed document is looked up by id and its stored text is parsed, so the token cap applies to it | [Lock the BFF](./README-GRAPHQL-CUSTOMIZATION.md#how-do-i-lock-the-bff-to-my-operations) |
| Parse | Token cap and source length cap, answered with a syntax error (`DEFAULT_MAX_PARSE_TOKENS`, `DEFAULT_MAX_SOURCE_LENGTH`) | [Limits and defaults](./README-GRAPHQL-CUSTOMIZATION.md#how-do-i-change-the-limits-and-defaults) |
| Validation rules | Depth, alias and field limits; the `__schema` / `__type` budget; mutation rules; at most `DEFAULT_MAX_VALIDATION_ERRORS` errors reported, then validation stops (variable errors: `DEFAULT_MAX_COERCION_ERRORS`) | [Rules vs middleware](./README-GRAPHQL-CUSTOMIZATION.md#rules-vs-middleware) |
| Mutation guard | Mutations need a same-origin browser request, an allowed origin or a bearer token, and a body of an allowed content type; runs once the document has parsed and validated | [Allow another origin](./README-GRAPHQL-CUSTOMIZATION.md#how-do-i-allow-another-origin) |
| Content-type guard | Any other operation carried by a body whose content type is not in `DEFAULT_ALLOWED_CONTENT_TYPES` (JSON by default) is refused with `CONTENT_TYPE_UNSUPPORTED` (415); runs after the mutation guard, once the document has parsed and validated | [Request methods and content types](#request-methods-and-content-types) |
| Operation middleware | Upstream call cap; optional deadline; logging | [Cap upstream calls](./README-GRAPHQL-CUSTOMIZATION.md#how-do-i-cap-upstream-calls-per-request) |
| Field middleware and resolvers | Authorization per field or per operation; your own checks | [Authorization and locking](./README-GRAPHQL-CUSTOMIZATION.md#authorization-and-locking) |
| Response | Errors masked; `Cache-Control: no-store`; response headers allowlisted | [Restrict headers](./README-GRAPHQL-CUSTOMIZATION.md#how-do-i-restrict-headers) |

In-process `execute()` skips the guard and the CORS, body, persisted-operation, parse, content-type-guard and mutation-guard stages: it has no request, and it runs documents built at build time. Rules and middleware apply to both transports.

## Threats and the layer that answers them

| Threat | Answered by | Not covered | Reference |
|--------|-------------|-------------|-----------|
| A huge body or document exhausts server memory while it is parsed | Body cap, then token cap. Rules run after parsing, so they cannot bound this | A body under the cap that is still expensive to answer: see the next row | [API4], [CWE-770]; the caps themselves are our own |
| A small document that is expensive to run (deep nesting, many aliases, many fields) | Depth, alias and field rules, before anything executes | Cost that depends on variables: the catalog queries cap their argument values (next row), other resolvers do not | [Cheat Sheet]: Query Limiting; [GraphQL.org]: Depth limiting |
| A small document with large argument values (a `limit` of thousands, a list of thousands of ids) makes SCAPI do disproportionate work | Argument caps in the catalog resolvers (`ARGUMENT_LIMITS`): over-cap values fail with `BAD_USER_INPUT` before any SCAPI call | Arguments of resolvers you add: bound them the same way ([how-to](./README-GRAPHQL-CUSTOMIZATION.md#how-do-i-change-the-limits-and-defaults)) | [API4]; the id, length, `inventoryIds`, `q`, `sort` and refinement caps follow SCAPI's documented bounds, the others are the BFF's own |
| Repeated `__schema` / `__type` roots multiply large responses | The introspection budget. `/api/graphql` serves no introspection at all | Anything else that repeats a large selection: set `maxFieldCount` for your schema | [Cheat Sheet]: Introspection + GraphiQL; the budget is our own |
| One request fans out to many SCAPI calls | Upstream call cap | Slow calls: without `createOperationDeadline` a request runs until it finishes | [API4]; [Cheat Sheet]: Query Cost Analysis |
| A slow request holds a connection and its upstream work | `createOperationDeadline` | Off by default | [API4]; [Cheat Sheet]: Timeouts |
| A cross-site page makes a browser send a mutation | Cookie sessions refused on `/api/graphql`; origin check and allowed-content-type requirement for mutations | In-process `execute()` and other `POST` routes: [Defaults and limits](./README-GRAPHQL.md#defaults-and-limits) lists the checks they need | [CWE-352] |
| A session-changing mutation sent together with other root fields | `exclusive` in `createMutationRules` | Rate of attempts: see below | Our own |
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

A form-encoded `POST` is a request a page on any origin can make a visitor's browser send without a preflight, which is why the endpoint refuses it. A `GET` query is such a request too: a query you add that has side effects can be triggered cross-site when the visitor's cookie session is accepted. Keep custom queries free of side effects (put those in mutations), and keep `security.graphql.allowCookieSessions` off unless the browser itself calls the endpoint.

`DEFAULT_ALLOWED_CONTENT_TYPES` in `src/graphql/config.server.ts` sets the accepted body types for queries and mutations alike. It can narrow or restore only types Yoga parses (`application/json`, `application/graphql+json`, `application/graphql`, form-encoded); any other type gets Yoga's empty 415 before the guard runs. Entries are bare media types such as `application/json`; wildcards, parameters and an empty list throw at startup.

Operation names reach the log through `createOperationLogging` cut at `DEFAULT_MAX_LOGGED_OPERATION_NAME_LENGTH` (64) characters in `config.server.ts` (ending in `...`), with anything but letters, digits and `_` replaced by `?`.

## How the numbers fit together

The limits act in sequence: body (bytes) → parse (tokens, characters) → validation (depth, aliases, fields) → middleware (upstream calls). Each catches what the one before it cannot see:

- Comments and whitespace cost no tokens, so the source length cap bounds a document padded with them and the token cap bounds dense documents. The body cap bounds the variables JSON of a `POST`, which the parser never sees. A `GET` has no body: its document is bounded by the source length cap, while its `variables` and `extensions` are bounded only by the URL length limit of your server or CDN.
- A field with arguments costs several tokens, so the field limit does not bound tokens.

The body, token, source length and field limits are sized together:

| Limit | Default | Derived from |
|---|---|---|
| Body | 10,000 bytes | Several times the size of a typical operation with its variables, which leaves room for your own fields |
| Tokens | 2,000 | What the body holds at the density of typical operations (about 5 bytes per token) |
| Source length | 10,000 characters | A `POST` document cannot be longer than its body, so the limit only acts on a `GET`, and on a body limit you raise |
| Fields | 1,000 | A backstop for documents of bare fields: 2,000 tokens hold at most 2,000 of them, while typical operations (3 to 7 tokens per field, arguments included) reach the token limit first |

The constants are independent in code. To allow larger operations, raise them in the same proportion.

The introspection budget is separate. The standard introspection query is fixed by graphql-js and does not grow with your schema or your app, so its limits sit just above it and do not follow the operation limits. It also fits under the body and token limits above.

To size the caps for your own operations, parse your largest operation with `parse(document, { maxLexicalTokens: N })` from `graphql`, which throws when the document has more than `N` tokens, and lower `N` until it fails; `maxSourceLength` sizes the characters the same way.

## Production setup

1. [Lock the BFF to your persisted operations](./README-GRAPHQL-CUSTOMIZATION.md#how-do-i-lock-the-bff-to-my-operations) if only your own clients call it. Unlisted documents are then rejected; the parse-stage limits still apply to the listed ones.
2. Register `createOperationDeadline`; it is off by default.
3. Run the checklist in [Before you ship](./README-GRAPHQL.md#before-you-ship).

## What the defaults do not cover

- **Variables.** Rules see the document, not its variables. The catalog queries bound their own argument values (`ARGUMENT_LIMITS`); bound the list and paging arguments of any resolver you add in the resolver or in operation middleware.
- **Response size.** No default limit caps how large a response is.
- **Bearer tokens.** The guard decodes the claims and does not verify the signature; SCAPI verifies the token on each call. Do not authorize an action from the claims alone.
- **Rate of requests and sign-in attempts.** There is no built-in rate limit or bot check on `/api/graphql` or on [`/api/v1/sessions`](./README-GRAPHQL-AUTH.md). Apply rate limiting and bot control per route at your CDN or WAF.
- **Your own fields.** A field you add inherits the limits above and nothing more. Authorization, input validation and error messages are yours; see [How do I add a field?](./README-GRAPHQL-CUSTOMIZATION.md#how-do-i-add-a-field).

## Sources

- [OWASP GraphQL Cheat Sheet][Cheat Sheet]
- [OWASP Unrestricted Resource Consumption][API4]
- [OWASP Security Misconfiguration][API8]
- [GraphQL.org: Security][GraphQL.org]
- [CWE-770 Allocation of Resources Without Limits or Throttling][CWE-770]
- [CWE-352 Cross-Site Request Forgery][CWE-352]
- [CWE-209 Error Message Containing Sensitive Information][CWE-209]

No source names a limit on bytes, tokens or characters of a document or a budget for introspection on a GraphiQL page. Those values and their ordering are our own.

## Related

- [README-GRAPHQL.md](./README-GRAPHQL.md): defaults and limits, troubleshooting, checklist
- [README-GRAPHQL-CUSTOMIZATION.md](./README-GRAPHQL-CUSTOMIZATION.md): limits, rules, middleware, persisted operations
- [README-GRAPHQL-AUTH.md](./README-GRAPHQL-AUTH.md): the headless session API
- [README-GRAPHQL-DEPLOYMENT.md](./README-GRAPHQL-DEPLOYMENT.md): where the endpoints run
- [README-SECURITY-HEADERS.md](./README-SECURITY-HEADERS.md): the response headers around the BFF

[Cheat Sheet]: https://cheatsheetseries.owasp.org/cheatsheets/GraphQL_Cheat_Sheet.html
[API4]: https://owasp.org/API-Security/editions/2023/en/0xa4-unrestricted-resource-consumption/
[API8]: https://owasp.org/API-Security/editions/2023/en/0xa8-security-misconfiguration/
[GraphQL.org]: https://graphql.org/learn/security/
[CWE-770]: https://cwe.mitre.org/data/definitions/770.html
[CWE-352]: https://cwe.mitre.org/data/definitions/352.html
[CWE-209]: https://cwe.mitre.org/data/definitions/209.html
