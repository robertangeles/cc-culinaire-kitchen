# Local verification

Use Node.js 22 (the version in `.nvmrc` and CI) and pnpm 10.31.0. From the repository root:

```sh
pnpm install --frozen-lockfile
pnpm verify
```

`pnpm verify` runs lint, reachability, type checks, tests, and build in that order. It stops at the first failed check and exits nonzero. Fix that check and rerun the same command.

Pull-request CI still requires all four checks in [the CI workflow](.github/workflows/ci.yml). The local command covers the scripts in **Typecheck, test, build**. It does not run the other three checks:

- **Tenant isolation (real DB):** integration tests against disposable PostgreSQL.
- **Browser E2E (Playwright):** browser tests against a seeded app and the phone API integration step.
- **Phone app (typecheck, lint, test, bundle):** separate Expo checks when the phone or its workspace inputs change.
