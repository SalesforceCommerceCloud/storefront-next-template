# Storefront Next Template

A production-ready React storefront template for Salesforce B2C Commerce, built with React Router 7 and React 19.

## Prerequisites

Before you begin, ensure you have the following installed:

- **Node.js 24+** — [Download](https://nodejs.org/)
- **pnpm** — Install via `npm install -g pnpm` or see [pnpm.io](https://pnpm.io/installation)

## Quick Start

```bash
# 1. Clone or use this template
git clone https://github.com/SalesforceCommerceCloud/storefront-next-template my-storefront
cd my-storefront

# 2. Set up environment
cp .env.default .env
# Edit .env with your B2C Commerce credentials

# 3. Install and run
pnpm install
pnpm dev
```

Visit [http://localhost:5173](http://localhost:5173) to see your storefront.

## Getting Your Starting Point

### Option A: Use This Template (Recommended)

Click **"Use this template"** button → **"Create a new repository"** at the top of this page.

- ✅ Fresh repo with latest stable code
- ✅ Clean Git history
- ✅ Ready to customize

### Option B: Clone a Specific Version

Use a tagged release for version pinning:

```bash
# View available versions
git tag -l

# Clone specific version
git clone --branch v1.0.0 --depth 1 \
  https://github.com/SalesforceCommerceCloud/storefront-next-template my-storefront
```

Check **[Releases](../../releases)** for all versions.

### Template version & SDK compatibility

This template is dated by a **release stamp** (e.g. "June 2026"), recorded in `package.json` under `storefrontNext` (`templateRelease`, `templateVersion`, `minSdkVersion`). The Storefront Next **SDK** (`@salesforce/storefront-next-dev` / `-runtime`) versions separately, with SemVer. See the **[compatibility matrix](./docs/COMPATIBILITY.md)** for which SDK version each template release needs.

## Available Verticals

This repository is one of several published storefront templates, each starting from a different retail vertical. They share the same framework and core commerce capabilities. Each vertical can customize branding, content, components, and page layouts to fit that industry, so verticals may differ in more than just theme. Pick the one closest to your industry as a starting point, then customize it further.

| Vertical | Identifier | Repository |
|----------|------------|------------|
| Fashion / Retail | `fashion` | [storefront-next-template](https://github.com/SalesforceCommerceCloud/storefront-next-template) |
| Beauty / Cosmetic | `cosmetic` | [storefront-next-beauty](https://github.com/SalesforceCommerceCloud/storefront-next-beauty) |
| Footwear | `footwear` | [storefront-next-footwear](https://github.com/SalesforceCommerceCloud/storefront-next-footwear) |
| Foundations | `foundations` | [storefront-next-foundations](https://github.com/SalesforceCommerceCloud/storefront-next-foundations) |
| Furniture | `furniture` | [storefront-next-furniture](https://github.com/SalesforceCommerceCloud/storefront-next-furniture) |
| Luxury | `luxury` | [storefront-next-luxury](https://github.com/SalesforceCommerceCloud/storefront-next-luxury) |

Each repository ships with its own default demo data out of the box. Connect your own B2C Commerce instance to browse your real catalog.

The [Storefront Next CLI](https://www.npmjs.com/package/@salesforce/storefront-next-dev) can also generate a new project instead of cloning a repo directly:

- `sfnext create-storefront` with no flag prompts you to pick a vertical interactively.
- `sfnext create-storefront --vertical <identifier>` (e.g. `--vertical cosmetic`) skips the prompt and clones that vertical's repo directly. Use the `Identifier` column above, not the display name.

## Configuration

All settings are defined in `config.server.ts` and can be configured via environment variables—no code changes required.

### Setup

```bash
cp .env.default .env
# Edit .env with your B2C Commerce credentials
```

### Required Variables

```bash
PUBLIC__app__commerce__api__clientId=your-client-id
PUBLIC__app__commerce__api__organizationId=your-org-id
PUBLIC__app__commerce__api__shortCode=your-short-code
```

### How It Works

Use the `PUBLIC__` prefix with double underscores (`__`) to set any config path:

```bash
# Environment variable         →  Config path
PUBLIC__app__site__locale=en-GB   →  config.app.site.locale
PUBLIC__app__site__currency=EUR   →  config.app.site.currency
```

Values are automatically parsed (numbers, booleans, JSON arrays/objects).

See [Configuration Guide](./docs/README-CONFIG.md) for complete documentation.

## Deployment

Deploy your storefront to Salesforce B2C Commerce's Managed Runtime:

```bash
pnpm build
pnpm push
```

`pnpm push` reads `MRT_PROJECT` and `MRT_ENVIRONMENT` (`MRT_TARGET` is still accepted) from `.env`. Choose the Managed Runtime API with `--mrt-backend` (or `MRT_BACKEND`):

| Backend | Credentials |
|---|---|
| `legacy` (default) | MRT API key (`MRT_API_KEY` or `~/.mobify`) |
| `scapi` | Account Manager API client with the `sfcc.storefront.deployments.rw` scope: `SFCC_CLIENT_ID`, `SFCC_CLIENT_SECRET`, `SFCC_SHORTCODE`, `SFCC_TENANT_ID` |
| `auto` | SCAPI when those are set, otherwise legacy |

```bash
pnpm push --mrt-backend scapi --environment staging --wait
```

See the [Deployment Guide](https://www.npmjs.com/package/@salesforce/storefront-next-dev?activeTab=readme) for all options and [MRT Backends](https://salesforcecommercecloud.github.io/b2c-developer-tooling/cli/mrt.html#mrt-backends) for backend details.

### GitHub release pipeline

The included GitHub Actions workflows implement a release-candidate pipeline:

- Pull requests run lint, type checking, unit tests, bundle-size validation, and advisory Lighthouse checks. They never select a GitHub Environment or receive deployment credentials.
- A push to `latest` builds and verifies one release package, then deploys it to the configured Test destination. **Deploy Latest to Test** can manually recover that flow only when run from `latest`.
- Pushing a `release-*` tag validates and packages a candidate without deployment.
- **Actions → Promote Release Tag** manually deploys a selected `release-*` tag to Development or Staging. Production deployment and Commerce code replication remain manual release-operator work.

Create and protect immutable release tags:

```sh
git tag -a release-2026.11.0 -m "Release 2026.11.0"
git push origin release-2026.11.0
```

Before enabling deployment, create the target GitHub Environments and add the repository-level Actions variable `DEPLOY_ENVIRONMENT_NAMES`. It maps logical release stages to the actual GitHub Environment names, which may use any naming convention:

```json
{
  "Test": "realm_sandbox_storefront",
  "Development": "realm_development_storefront",
  "Staging": "realm_staging_storefront"
}
```

Test is required for automatic deployment from `latest`. Development and Staging are optional until they are explicitly mapped. A deployment stops before selecting an environment when its mapping is missing, empty, invalid, or names an environment that does not already exist. Configure target-specific credentials and variables on each mapped GitHub Environment; the workflow does not create environments or infer stage assignments.

See [CI/CD](./docs/README-CI-CD.md) for the workflow model and GitHub Environment requirements, [Migrate to the GitHub RC Pipeline](./docs/migrations/github-rc-pipeline/README.md) when updating an existing repository, and [Verified Release Packages](./docs/README-RELEASE-PACKAGES.md) for package and deployment details. Ordinary branch pushes are intentionally unvalidated; use pull requests for quality validation.

### Bitbucket release pipeline

The included Bitbucket Cloud pipeline uses the same verified release package:

- Pull requests run lint, type checking, unit tests, bundle-size validation, and advisory Lighthouse checks without deployment steps.
- A push to `latest` builds one package and deploys its verified contents to the existing Test target. The `deploy-storefront` custom pipeline is a `latest`-only recovery path.
- A `release-*` tag builds a verified candidate and exposes one manual Staging deployment step. Production remains a manual release-operator handoff.

Bitbucket Cloud Free is supported; Bitbucket Premium is not required. Fast
Setup's repository variables configure Test immediately. To promote to a
distinct Staging target, create the `Staging` Bitbucket Deployment environment
and configure its target-specific secured Deployment variables; they override
the Test repository defaults only for that stage. A stage without overrides
falls back to Test and must not be treated as a distinct-target promotion.
Bitbucket Free does not provide Premium's custom
deployment permissions or deployment branch restrictions, so a manual step is
not an approval or credential boundary. See
[CI/CD](./docs/README-CI-CD.md#bitbucket-pipelines) for the staged setup,
Free-plan, fork-pull-request, duplicate-execution, and credential-control
limitations.

## B2C CLI

The [Salesforce B2C CLI](https://www.npmjs.com/package/@salesforce/b2c-cli) is included as a dev dependency for managing Commerce Cloud resources — environments, code deployments, cartridges, and more.

```bash
pnpm b2c --help       # See all available commands
```

## AI-Assisted Development

Set up the [B2C MCP server](https://salesforcecommercecloud.github.io/b2c-developer-tooling/mcp/) (`@salesforce/b2c-dx-mcp`) in your AI assistant. It bundles the Storefront Next skills (routing, data fetching, configuration, Page Designer, theming, testing), Commerce documentation search, SCAPI tooling, and Managed Runtime, log, and deployment tools. No separate skills installation is needed.

See [Storefront Next with the B2C tooling](https://salesforcecommercecloud.github.io/b2c-developer-tooling/guide/storefront-next.html) for workflows, or install the [standalone agent skills](https://salesforcecommercecloud.github.io/b2c-developer-tooling/guide/agent-skills.html). Agents working in this repo should also read [AGENTS.md](./AGENTS.md).

## Available Scripts

```bash
# Development
pnpm dev              # Start dev server
pnpm build            # Build for production
pnpm start            # Run production build

# Commerce Cloud
pnpm b2c              # B2C CLI (environments, deployments, cartridges)

# Testing & Quality
pnpm test             # Run tests
pnpm lint             # Lint code
pnpm typecheck        # Check TypeScript

# Storybook
pnpm storybook        # Component explorer
```

## Project Structure

```
src/
├── components/       # React components
├── routes/           # Page routes (file-based routing)
├── hooks/            # Custom React hooks
├── lib/              # Utilities and helpers
└── providers/        # React context providers
```

## Features

- ⚡ **SSR** — Server-side rendering with React 19
- 🛤️ **React Router 7** — File-based routing
- 🛒 **Commerce Cloud** — Full SCAPI integration
- 🎨 **Tailwind CSS 4** — Utility-first styling
- 🧪 **Vitest** — Fast unit testing
- 📚 **Storybook** — Component development
- 🌍 **i18n** — Multi-language support
- 🔍 **TypeScript** — Full type safety

## Documentation

- 📊 [Data Retrieval](./README-DATA.md)
- 🔐 [Authentication & Session Management](./README-AUTH.md)
- 🔐 [Client Context Tokens for Guest Shoppers](./docs/README-CCT.md)
- 🌍 [Internationalization (i18n)](./README-I18N.md)
- 🧪 [Tests & Coverage](./README-TESTS.md)
- 🔍 [Linting (OxLint), Formatting (Biome) & TypeScript Enforcement](./README-LINTING.md)
- 🖼️ [Images](./docs/README-IMAGES.md)
- 🧩 [Page Designer Components](./docs/README-PAGE-DESIGNER.md)
- ⚡ [Performance Best Practices](./docs/README-PERFORMANCE.md)
- 📈 [Performance Metrics](./docs/README-PERFORMANCE-METRICS.md)
- 🔎 [SEO (Hreflang, Canonical URLs, and Meta Tags)](./docs/README-SEO.md)
- 🎨 [UI and Styling](./docs/README-UI-STYLING.md)
- 🔌 [Adapter Pattern Implementation Guide](./docs/README-ADAPTER-PATTERN-GUIDE.md)
- 🔧 [SCAPI Client Overrides and Custom APIs](./docs/README-SCAPI.md)
- 🚚 [Delivery Estimates](./docs/README-DELIVERY-ESTIMATES.md)
- 📖 [Story Coverage & Code Quality Enforcement](./docs/README-STORY-COVERAGE.md)
- 🚀 [Migrating to React Router 7.18](./docs/migrations/react-router-7.18/README.md)
- 🔁 [CI/CD](./docs/README-CI-CD.md)
- 🚀 [Migrate to the GitHub RC Pipeline](./docs/migrations/github-rc-pipeline/README.md)
- 📦 [Verified Release Packages](./docs/README-RELEASE-PACKAGES.md)

## Contributing

This is a **mirror repository** synced from the [storefront-next monorepo](https://github.com/SalesforceCommerceCloud/storefront-next).

**To contribute:**
1. Visit the [monorepo](https://github.com/SalesforceCommerceCloud/storefront-next)
2. Submit issues or PRs there
3. Changes sync automatically to this repo

See [CONTRIBUTING.md](./CONTRIBUTING.md) for details.

## Support

- 📖 [Documentation](https://developer.salesforce.com/docs/commerce/sfnext/guide/sfnext-get-started.html)
- 🐛 [Report Issues](https://github.com/SalesforceCommerceCloud/storefront-next/issues)

## License

See [LICENSE](./LICENSE) for details.
