# Contributing to Mugambo

1. Set up the local fixture using the README and use the version of Node and pnpm pinned in the repository.
2. Keep browser presentation in `apps/web`, HTTP and owner-session policy in `apps/api`, and bounded remote operations in `packages/server-ops`. Add shared contracts in `packages/shared`.
3. Run `pnpm check` plus the fixture and browser tests before proposing changes to connect or file management. Keep real Docker Engine, DNS and TLS checks outside the local fixture test suite.
4. Don’t commit `.env`, owner access links, SSH credentials or data directories. Fixture and browser tests use generated local credentials.
