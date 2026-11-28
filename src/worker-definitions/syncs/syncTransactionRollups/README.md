# `syncTransactionRollups` Capability

## 1. Purpose & Description
- **Capability Key**: `syncTransactionRollups`
- **Type**: Notion Worker Sync (`worker.sync`)
- **Schedule**: `"6h"` (Runs every 6 hours)
- **Target Managed Database**: Shared `syncs` status database (`Sync ID` primary key)
- **Summary**: Dynamically ensures monthly USD number columns (`YYYY-MM`) exist on the **Budget Categories** (`BUDGET_CAT_DS_ID`) and **Parent Budget Categories** (`PARENT_BUDGET_CAT_DS_ID`) data sources, aggregates transaction amounts across all records in **Bank, Savings, & Credit Transactions** (`FIN_TRANSACTIONS_DS_ID`), and writes the monthly period totals to every Budget Category and Parent Budget Category page.

---

## 2. General Architecture
### Data Sources & Environment Variables
| Environment Variable | Role | Key Properties Read / Written |
| :--- | :--- | :--- |
| `FIN_TRANSACTIONS_DS_ID` | Source transactions database | Reads `Date` (date), `Amount` (number), `Budget Line` (relation to Category Mapping) |
| `CATEGORY_MAP_DS_ID` | Financial Category mapping table | Reads `Budget Categories` (relation to Budget Categories) |
| `BUDGET_CAT_DS_ID` | Budget Categories rollup target | Reads `Parent Category` (relation); Dynamically creates & writes `YYYY-MM` (number, dollar) |
| `PARENT_BUDGET_CAT_DS_ID` | Parent Budget Categories rollup target | Dynamically creates & writes `YYYY-MM` (number, dollar) |

### External & Shared Dependencies
- `@notionhq/client`: Notion API client (`Client`, `iteratePaginatedAPI`).
- `src/utils/rollup.ts`:
  - `formatMonthKey(dateStr)`: Extracts `YYYY-MM` from an ISO date string.
  - `loadHierarchyLookups(notion, env)`: Builds in-memory lookup maps (`mapToBudget` and `budgetToParent`).
  - `ensureNumberColumnsExist(notion, dsId, columns)`: Verifies and patches missing `YYYY-MM` dollar number columns onto a data source.
- `src/utils/retry.ts`: `withRetries(fn, tries)` exponential backoff wrapper.
- `src/utils/syncResult.ts`: `buildSyncResult(syncID, state, hasMore)` status record builder.

---

## 3. Specific Technical Design (Current Baseline)

### Execution Flow & Methods
1. **`SyncFunction(state, { notion })`** ([function.ts](./function.ts)):
   - Entrypoint registered in [definition.ts](./definition.ts) and exposed via [index.ts](./index.ts).
   - Calls `getSyncEnv()` to read data source IDs from `process.env`.
   - Calls `loadHierarchyLookups(notion, env)` to resolve `CATEGORY_MAP_DS_ID -> BUDGET_CAT_DS_ID -> PARENT_BUDGET_CAT_DS_ID`.
   - Calls `aggregateAllTransactions(notion, env, lookups)` to iterate through all pages in `FIN_TRANSACTIONS_DS_ID` using `iteratePaginatedAPI`.
   - Calls `ensureNumberColumnsExist` on both `BUDGET_CAT_DS_ID` and `PARENT_BUDGET_CAT_DS_ID` for all discovered `YYYY-MM` keys.
   - Calls `updateCategoriesBatch` for `BUDGET_CAT_DS_ID` and `PARENT_BUDGET_CAT_DS_ID`.
   - Returns `buildSyncResult(syncID, summary, false)`.
2. **`aggregateAllTransactions(notion, env, lookups)`**:
   - Queries every transaction page in `FIN_TRANSACTIONS_DS_ID` in a single execution and delegates each page to `accumulateTransaction`.
3. **`accumulateTransaction(page, lookups, totals)`**:
   - Reads `Date`, `Amount`, and `Budget Line` (`TX_CATEGORY_MAP_PROP`) relation ID.
   - Resolves `budgetId` via `lookups.mapToBudget` and `parentId` via `lookups.budgetToParent`.
   - Calls `addAmountToMap` to accumulate rounded dollar amounts into `budgetTotals` and `parentTotals`.
4. **`updateCategoriesBatch(notion, dsId, totalsMap, months)` & `buildMonthlyProperties(pageMonths, allMonths)`**:
   - Queries all pages in the target category data source and calls `notion.pages.update` on every page with all `months` keys set to `{ number: val }`.

---

## 4. Architecture & Design Diagrams

### Component Architecture Diagram
```mermaid
flowchart TD
    subgraph Worker["Notion Worker: syncTransactionRollups"]
        Def["SyncDefinition (definition.ts)"]
        Fn["SyncFunction (function.ts)"]
        RollupUtil["Rollup Utilities (src/utils/rollup.ts)"]
        RetryUtil["Retry Utility (src/utils/retry.ts)"]
        SyncRes["SyncResult Builder (src/utils/syncResult.ts)"]
    end

    subgraph Notion["Notion Data Sources"]
        TxDS[("FIN_TRANSACTIONS_DS_ID\n(Bank, Savings, & Credit Transactions)")]
        MapDS[("CATEGORY_MAP_DS_ID\n(Financial Category Mapping)")]
        BudgetDS[("BUDGET_CAT_DS_ID\n(Budget Categories)")]
        ParentDS[("PARENT_BUDGET_CAT_DS_ID\n(Parent Budget Categories)")]
        SyncsDB[("Managed Syncs DB")]
    end

    Def --> Fn
    Fn --> RollupUtil
    Fn --> RetryUtil
    Fn --> SyncRes
    RollupUtil -->|"Query mappings & parents"| MapDS
    RollupUtil -->|"Query parents & patch YYYY-MM cols"| BudgetDS
    RollupUtil -->|"Patch YYYY-MM cols"| ParentDS
    Fn -->|"Query all transactions"| TxDS
    Fn -->|"Update all YYYY-MM totals"| BudgetDS
    Fn -->|"Update all YYYY-MM totals"| ParentDS
    SyncRes -->|"Upsert sync status"| SyncsDB
```

### Sequence Diagram
```mermaid
sequenceDiagram
    autonumber
    participant Runtime as Notion Worker Runtime
    participant Sync as SyncFunction
    participant Util as rollup.ts
    participant Notion as Notion API

    Runtime->>Sync: execute(state, { notion })
    Sync->>Util: loadHierarchyLookups(notion, env)
    Util->>Notion: dataSources.query(CATEGORY_MAP_DS_ID)
    Notion-->>Util: Mapping pages
    Util->>Notion: dataSources.query(BUDGET_CAT_DS_ID)
    Notion-->>Util: Budget Category pages
    Util-->>Sync: HierarchyLookups { mapToBudget, budgetToParent }

    loop iteratePaginatedAPI over all transactions
        Sync->>Notion: dataSources.query(FIN_TRANSACTIONS_DS_ID)
        Notion-->>Sync: Page batch (100 rows)
        Sync->>Sync: accumulateTransaction(page, lookups, totals)
    end

    Sync->>Util: ensureNumberColumnsExist(BUDGET_CAT_DS_ID, months)
    Util->>Notion: GET & PATCH data_sources/{BUDGET_CAT_DS_ID}
    Sync->>Util: ensureNumberColumnsExist(PARENT_BUDGET_CAT_DS_ID, months)
    Util->>Notion: GET & PATCH data_sources/{PARENT_BUDGET_CAT_DS_ID}

    Sync->>Notion: dataSources.query(BUDGET_CAT_DS_ID)
    loop Every Budget Category page
        Sync->>Notion: pages.update(page.id, all months)
    end

    Sync->>Notion: dataSources.query(PARENT_BUDGET_CAT_DS_ID)
    loop Every Parent Category page
        Sync->>Notion: pages.update(page.id, all months)
    end

    Sync-->>Runtime: buildSyncResult(syncID, summary, hasMore: false)
```

### Class & Data Model Diagram
```mermaid
classDiagram
    class SyncDefinition {
        +string name
        +string title
        +string description
        +string schedule
        +execute(state, context) Promise~SyncResult~
    }

    class RollupEnv {
        +string FIN_TRANSACTIONS_DS_ID
        +string CATEGORY_MAP_DS_ID
        +string BUDGET_CAT_DS_ID
        +string PARENT_BUDGET_CAT_DS_ID
        +string BUDGET_LINES_DS_ID
    }

    class HierarchyLookups {
        +Map~string, string~ mapToBudget
        +Map~string, string~ budgetToParent
    }

    class RollupTotals {
        +Map~string, Map~string, number~~ budgetTotals
        +Map~string, Map~string, number~~ parentTotals
        +Set~string~ allMonths
    }

    class SyncTransactionRollupsModule {
        +SyncFunction(state, context) Promise~any~
        -getSyncEnv() RollupEnv
        -aggregateAllTransactions(notion, env, lookups) Promise~RollupTotals~
        -accumulateTransaction(page, lookups, totals) void
        -addAmountToMap(targetMap, catId, monthKey, amount) void
        -updateCategoriesBatch(notion, dsId, totalsMap, months) Promise~void~
        -buildMonthlyProperties(pageMonths, allMonths) Record~string, any~
    }

    SyncDefinition --> SyncTransactionRollupsModule : invokes
    SyncTransactionRollupsModule ..> RollupEnv : uses
    SyncTransactionRollupsModule ..> HierarchyLookups : uses
    SyncTransactionRollupsModule ..> RollupTotals : aggregates
```
