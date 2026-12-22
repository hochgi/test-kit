# APPENDIX — PGlite Adapter Landscape & Sequelize Evaluation

This document captures the research and evaluation performed before building `@hochgi/test-kit-pg-sequelize`. It is intended as a reference for future architectural decisions around ORM selection and test-kit support.

---

## 1. PGlite Adapter Landscape

[PGlite](https://github.com/electric-sql/pglite) runs real PostgreSQL (compiled to WebAssembly) entirely in-process — no Docker, no server, no infrastructure. Test-kit uses it as the backing store for `pg-*` packages because it offers **faithful SQL behavior** (JSONB, GIN, CTEs, window functions, etc.) without infrastructure overhead.

### ORMs / query builders with native or community PGlite support

| Library | PGlite adapter | Notes |
| :--- | :--- | :--- |
| **Kysely** | `kysely-pglite-dialect` (1st-party example) | Native dialect. Used by `test-kit-pg-kysely`. |
| **Knex** | `knex-pglite` (community) | Drop-in client. Used by `test-kit-pg-knex`. |
| **Drizzle** | `drizzle-orm/pglite` (1st-party) | Native driver included in Drizzle core. |
| **TypeORM** | `typeorm-pglite` (community) | Community adapter; wraps PGlite as a TypeORM driver. |
| **Prisma** | `@prisma/adapter-pg-worker` + PGlite | Prisma's driver adapter protocol; community examples exist. |
| **Orange ORM** | Built-in PGlite support | Niche ORM with native PGlite dialect. |

### ORMs / query builders **without** PGlite support

| Library | Status |
| :--- | :--- |
| **Sequelize** | No Sequelize dialect for PGlite. `dialectModule` in v6 accepts a `pg`-compatible module, so we hand it the real `pg` over PGlite's first-party `@electric-sql/pglite/node-postgres` connection (pglite 0.5.13 and later). **Sequelize v7 removes `dialectModule`**, closing this path. |
| **MikroORM** | No native PGlite adapter. Uses `knex` internally; theoretically possible via `knex-pglite`, but not validated. |

---

## 2. Approaches Evaluated for Sequelize

### 2a. `pg` over `@electric-sql/pglite/node-postgres` via `dialectModule` ✅ (chosen)

- **What it does:** Sequelize v6 gets the real `pg` module through `dialectModule`. Its `Client` is the real `pg.Client`, given a connection from `createPgConfig(pglite)` in `@electric-sql/pglite/node-postgres` instead of a socket, a fresh one per client. `pg` does its own protocol handling and type parsing on top.
- **Pros:** Real PostgreSQL execution and the real `pg` driver, so results parse as in production (`BIGINT` comes back as a string). Aligns with test-kit's "no emulation" philosophy. The connection is maintained by the PGlite authors. Works with the existing Sequelize v6 codebase, and raw multi-statement queries work.
- **Cons:** PGlite's connection plugs into `pg.Client` internals (the undocumented `connection` option), so a `pg` release can break it. Still needs a closure-based dialect module to avoid a `lodash.cloneDeep` crash in Sequelize.
- **Verdict:** Pragmatic and faithful. Recommended for the short/medium term.

### 2b. `pg-mem` via `dialectModule` ❌

- **What it does:** JavaScript-based in-memory PostgreSQL *emulator*. Intercepts SQL and executes it in a custom JS engine.
- **Pros:** Zero native dependencies, fast startup.
- **Cons:**
  - **Not real PostgreSQL.** SQL is parsed and executed by a JavaScript engine — subtle divergence on ENUM handling, introspection queries (`pg_type`, `pg_class`), and JSONB edge cases.
  - The `pg-mem` repository itself has an *empty* Sequelize compatibility test file (`adapters/adapters-tests/pg-mem-sequelize.spec.ts`), suggesting known compatibility gaps.
  - Contradicts test-kit's core philosophy: "run real Postgres via WASM, not a hand-rolled emulator."
- **Verdict:** Unsuitable. Tests would pass against an approximation, not the real engine.

### 2c. Testcontainers ❌

- **What it does:** Spins up a real PostgreSQL Docker container per test suite.
- **Pros:** Perfectly faithful — it *is* real Postgres.
- **Cons:** Requires Docker on the developer machine and in CI. Contradicts test-kit's "no infrastructure" principle. Slower cold start (~2-5s per container).
- **Verdict:** Valid for integration/E2E tests, but not for the lightweight component-test workflow test-kit targets.

### 2d. SQLite in-memory via `dialect: 'sqlite'` ❌

- **What it does:** Sequelize natively supports SQLite, which can run `:memory:` databases.
- **Pros:** Zero dependencies, instant startup.
- **Cons:** **Different SQL dialect.** PostgreSQL-specific syntax (JSONB operators, `::` casts, `ILIKE`, `ARRAY` types, `ON CONFLICT`, `RETURNING`) will fail or behave differently on SQLite. Tests become unreliable.
- **Verdict:** Unsuitable for testing PostgreSQL-targeted code.

### 2e. A community `pg`-compatible shim via `dialectModule` (replaced in 3.0)

- **What it did:** Wrapped PGlite behind the `pg` module interface (`Client`, `Pool`). `@hochgi/test-kit-pg-sequelize` 2.x used it.
- **Why it was replaced:** It never supported a pglite release after 0.3, and its repository is no longer available. Unlike `pg` against a real Postgres, it also returned `BIGINT` as a number and rejected raw multi-statement queries.

---

## 3. ORM Migration Analysis

Given the absence of a native PGlite-Sequelize adapter, we evaluated whether migrating an existing Sequelize v6 codebase to an ORM with native PGlite support would be practical.

### What a typical Sequelize v6 codebase depends on

Services built on Sequelize v6 + `sequelize-typescript` tend to lean on Sequelize-specific features:
  - **Decorator-based models:** `@Table`, `@Column`, `@BelongsTo`, `@HasMany`, `@BelongsToMany`, `@Scopes`
  - **Lifecycle hooks:** `@BeforeSave`, `@AfterFind`, `@BeforeCreate`
  - **Query operators:** `Op.gt`, `Op.lt`, `Op.in`, `Op.like`, `Op.or`, `Op.and`
  - **Advanced features:** `DataType.VIRTUAL` (computed columns), polymorphic associations, `Sequelize.literal()` for raw SQL fragments, `$association.column$` nested `where` clauses, `findOrCreate`, `paranoid` (soft deletes)
- Even a thin service usually still uses `findOrCreate`, `Op` operators, and cross-table associations.

### Comparison with PGlite-native ORMs

| Feature | Sequelize v6 | TypeORM | Drizzle | Prisma | MikroORM |
| :--- | :--- | :--- | :--- | :--- | :--- |
| PGlite adapter | ❌ (via `pg` + `node-postgres`) | ✅ (`typeorm-pglite`) | ✅ (native) | ✅ (adapter protocol) | ❌ (knex internally) |
| Decorator models | ✅ | ✅ (similar) | ❌ (schema objects) | ❌ (schema file) | ✅ (similar) |
| Scopes | ✅ `@Scopes` | ❌ (manual) | ❌ | ❌ | ❌ |
| Lifecycle hooks | ✅ `@BeforeSave` etc. | ✅ `@BeforeInsert` etc. | ❌ | ❌ (middleware, different API) | ✅ |
| `Op` operators | ✅ | ❌ (query builder) | ❌ (SQL-like API) | ❌ (filter objects) | ❌ (query builder) |
| `findOrCreate` | ✅ | ❌ (manual upsert) | ❌ | ✅ `upsert` | ❌ |
| `DataType.VIRTUAL` | ✅ | ❌ | ❌ | ❌ | ✅ (virtual) |
| Paranoid soft deletes | ✅ built-in | ✅ `@DeleteDateColumn` | ❌ (manual) | ❌ (manual) | ✅ `@SoftDelete` |
| `$association.col$` WHERE | ✅ | ❌ | ❌ | ❌ | ❌ |

### Migration effort assessment

**TypeORM** is the closest match in terms of decorator style and feature set. However, migrating even a thin service requires:

1. Rewriting all model definitions (different decorator API, no `@Scopes`)
2. Rewriting all query code (`findAll` → `find`, `Op.gt` → `MoreThan()`, etc.)
3. Replacing lifecycle hooks with TypeORM's subscriber/listener pattern
4. Replacing `findOrCreate` with manual `INSERT ... ON CONFLICT` or `upsert`
5. Replacing `Sequelize.literal()` with `QueryBuilder` raw expressions
6. Testing all edge cases around association loading, transaction handling, and raw queries

For heavier services, the effort is a **major rewrite** — weeks of work per service plus extensive regression testing.

**Drizzle** and **Prisma** are even further from Sequelize's API (no decorators, no hooks, different query patterns), making migration substantially harder.

**Verdict:** Migrating away from Sequelize solely for PGlite test compatibility is rarely practical for a codebase of any size. Running Sequelize on `pg` over PGlite's `node-postgres` connection is the right trade-off.

---

## 4. Recommendations for the Future

### Short-term (now)

Use `@hochgi/test-kit-pg-sequelize` (Sequelize on `pg` over `@electric-sql/pglite/node-postgres`) for component testing existing Sequelize v6 services. This preserves the codebase investment while enabling PGlite-backed tests with the same `QueryProbe` workflow as Kysely and Knex.

### Medium-term (new services)

For **new services**, prefer an ORM/query builder with native PGlite support:

- **Knex** → `@hochgi/test-kit-pg-knex` (already available, well-tested)
- **Kysely** → `@hochgi/test-kit-pg-kysely` (already available, well-tested)
- **TypeORM** → Closest to Sequelize's decorator style. A `test-kit-pg-typeorm` package could be added using the community `typeorm-pglite` adapter.
- **Drizzle** → Modern, type-safe. `@hochgi/test-kit-pg-drizzle` (already available, on its native PGlite driver).

This avoids the `dialectModule` path for new code while allowing existing services to remain on Sequelize.

### Long-term (migration, if warranted)

If a team decides to standardize on a single ORM:

1. **Start with thin services** as migration pilots.
2. **Prefer TypeORM** for the migration target — it has the most similar decorator-based model definition and is the easiest migration path from `sequelize-typescript`.
3. Add a `@hochgi/test-kit-pg-typeorm` package to support migrated services.
4. Migrate heavier services only after validating the pattern on simpler ones.

### Monitor

- **`@electric-sql/pglite/node-postgres`** — it plugs into `pg.Client` internals; track `pg` and pglite releases.
- **Sequelize v7** — if v7 introduces a new pluggable dialect/driver system (replacing `dialectModule`), revisit the adapter approach.
- **PGlite ecosystem** — new Sequelize adapters may appear as PGlite adoption grows.
