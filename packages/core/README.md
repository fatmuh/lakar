# @lakar/core

Document core: ID allocator, operation transactions (working copy, full rollback), per-document locks, migrations.

- **Related AD:** AD-2 (schema validation), AD-3 (8-character IDs), AD-4 (transactions: an uncaught error =
  full rollback, success = one revision).
- **Dependency direction:** `core → schema`.

## Main exports

- `createDocument`, `beginTransaction`, `transact`, types `Transaction`, `CommitResult`.
- `IdAllocator`, `collectIds`, `DocumentLocks`.
- `migrateDocument`, `parseDocument`, `MIGRATIONS`.
- `isPlainObject` (JSON object guard, also used by exec).

## Limits

- An IO_FORBIDDEN package: no Node APIs; file storage belongs to the daemon (`DocStore`).
- Agents see op error messages (`add`, `update`, …) through `execute`; change them only on purpose.

## Tests

```bash
/opt/node-26/bin/pnpm build
/opt/node-26/bin/pnpm exec vitest run packages/core
```

All repo tests: `/opt/node-26/bin/pnpm test` (from the root).
