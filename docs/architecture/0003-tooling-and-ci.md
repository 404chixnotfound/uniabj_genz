# ADR 0003: npm, ESLint and GitHub Actions

Status: accepted; not yet proven by a clean install. Date: 2026-11-28.

**Decisions**
- npm with a committed lockfile. `pnpm-workspace.yaml` is removed so there is only one package manager.
  Packages are still imported by relative path; revisit workspaces when a second app is added.
- Exact dev dependency versions.
- Stay on TypeScript 6.0.3: typescript-eslint documents support for `>=4.8.4 <6.1.0`
  (https://typescript-eslint.io/users/dependency-versions/, checked 2026-11-28). Do not move to 7 until it does.
- ESLint 10.15.0 with typescript-eslint 8.74.0. Rules are the non-type-checked recommended set plus a few core rules.
- Shared packages are also compiled without DOM or Node types (`tsconfig.core.json`), and
  `scripts/check-boundaries.mjs` blocks imports from outside the shared packages.
- GitHub Actions runs `npm ci` and `npm run check`. It requires `package-lock.json`.
  Actions are referenced by major tag; pin to commit SHAs before any workflow gets secrets or write access.

**Open.** The lockfile does not exist yet because the build environment had no registry access.
