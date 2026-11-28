# `syncTransactionRollups` Capability

## 1. Purpose & Description
- **Capability Key**: `syncTransactionRollups`
- **Type**: Notion Worker Sync (`worker.sync`)
- **Schedule**: `"6h"` (Runs every 6 hours)
- **Target Managed Database**: Shared `syncs` status database (`Sync ID` primary key)
- **Summary**: Paginates through mapped records in **Bank, Savings, & Credit Transactions** (`FIN_TRANSACTIONS_DS_ID`) in deterministic 15-page (`1,500`-record) batches across sync cycle invocations using `nextState`, dynamically ensures `YYYY-MM` USD number columns exist on **Budget Categories** (`BUDGET_CAT_DS_ID`) and **Parent Budget Categories** (`PARENT_BUDGET_CAT_DS_ID`), and performs diff-checked updates so only category pages whose monthly totals actually changed are written.

---

## 2. General Architecture
### Data Sources & Environment Variables
| Environment Variable | Role | Key Properties Read / Written |
| :--- | :--- | :--- |
| `FIN_TRANSACTIONS_DS_ID` | Source transactions database | Filtered by `Budget Line` (`is_not_empty`), sorted by `created_time` ascending; reads only `Date`, `Amount`, and `Budget Line` via `filter_properties` |
| `CATEGORY_MAP_DS_ID` | Financial Category mapping table | Reads `Budget Categories` (relation to Budget Categories) once on cycle initialization |
| `BUDGET_CAT_DS_ID` | Budget Categories rollup target | Reads `Parent Category` (relation) and existing `YYYY-MM` numbers; creates missing `YYYY-MM` columns and updates changed totals |
| `PARENT_BUDGET_CAT_DS_ID` | Parent Budget Categories rollup target | Reads existing `YYYY-MM` numbers; creates missing `YYYY-MM` columns and updates changed totals |

### External & Shared Dependencies
- `@notionhq/client`: Notion API client (`Client`).
- `src/utils/rollup.ts`:
  - `TX_CATEGORY_MAP_PROP`: Shared constant (`"Budget Line"`).
  - `formatMonthKey(dateStr)`: Extracts `YYYY-MM` from an ISO date string.
  - `addRoundedAmount(targetMap, catId, colKey, amount)`: Accumulates 2-decimal rounded currency amounts into nested maps.
  - `loadHierarchyLookups(notion, env)`: Builds in-memory lookup maps (`mapToBudget` and `budgetToParent`).
  - `ensureNumberColumnsExist(notion, dsId, columns)`: Verifies and patches missing `YYYY-MM` dollar number columns onto a data source.
  - `updateChangedCategoryTotals({ notion, dsId, totalsMap, columns })` & `buildChangedNumberProperties(page, pageTotals, columns)`: Diff-checks existing page property values against calculated totals and updates only modified pages/columns.
- `src/utils/retry.ts`: `withRetries(fn, tries)` exponential backoff wrapper.
- `src/utils/syncResult.ts`: `buildSyncResult(syncID, state, hasMore, nextState)` status record builder with multi-step `nextState` support.

---

## 3. Specific Technical Design

### Multi-Step Pagination & Diff-Check Execution Flow
1. **`SyncFunction(state, { notion })`** ([function.ts](./function.ts)):
   - Entrypoint registered in [definition.ts](./definition.ts) and exposed via [index.ts](./index.ts).
   - Calls `initOrResumeSession(notion, env, state)`:
     - On Step 1 (`!state?.cursor`), loads `HierarchyLookups` from `CATEGORY_MAP_DS_ID` and `BUDGET_CAT_DS_ID` and initializes an empty `ActiveRollupSession`.
     - On subsequent steps (`state?.cursor`), deserializes `SerializedRollupState` (including cached `lookups` and running `totals`) without re-querying the mapping tables.
   - Calls `aggregatePageBatch(notion, env.FIN_TRANSACTIONS_DS_ID, session)` to process up to `PAGES_PER_EXECUTION` (`15` pages = `1,500` records) using `queryTransactionPage`.
   - **Intermediate Step (`nextCursor !== null`)**:
     - Serializes the session into `SerializedRollupState` via `serializeSession` and returns `buildSyncResult(syncID, msg, true, nextState)` so the Notion Worker runtime immediately invokes the next step in the sync cycle.
   - **Final Step (`nextCursor === null`)**:
     - Calls `finalizeCategoryRollups(notion, env, session.totals)` which ensures all discovered `YYYY-MM` columns exist and calls `updateChangedCategoryTotals` on both `BUDGET_CAT_DS_ID` and `PARENT_BUDGET_CAT_DS_ID`.
     - Returns `buildSyncResult(syncID, summary, false)`.
2. **`queryTransactionPage(notion, dsId, cursor)`**:
   - Queries `FIN_TRANSACTIONS_DS_ID` with:
     - `page_size: 100`
     - `start_cursor: cursor`
     - `filter_properties: ["Date", "Amount", "Budget Line"]` (minimizes payload size and latency)
     - `filter: { property: "Budget Line", relation: { is_not_empty: true } }`
     - `sorts: [{ timestamp: "created_time", direction: "ascending" }]` (guarantees deterministic keyset pagination across invocations)
3. **`updateChangedCategoryTotals` & `buildChangedNumberProperties`** ([src/utils/rollup.ts](../../../utils/rollup.ts)):
   - Compares each calculated `YYYY-MM` total with `page.properties?.[col]?.number` already returned when querying the category data source.
   - Emits `notion.pages.update` **only** when at least one month's value differs, eliminating redundant API writes and preventing `429 rate_limited` errors.

---

## 4. Architecture & Design Diagrams

### Component Architecture Diagram
```mermaid
flowchart TD
    subgraph Worker["Notion Worker: syncTransactionRollups"]
        Def["SyncDefinition (definition.ts)"]
        Fn["SyncFunction (function.ts)"]
        StateSer["Session Serializer\n(serializeSession / deserializeSession)"]
        RollupUtil["Rollup Utilities (src/utils/rollup.ts)\n- loadHierarchyLookups\n- ensureNumberColumnsExist\n- updateChangedCategoryTotals\n- buildChangedNumberProperties"]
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
    Fn --> StateSer
    Fn --> RollupUtil
    Fn --> RetryUtil
    Fn --> SyncRes
    RollupUtil -->|"Step 1: Query mappings"| MapDS
    RollupUtil -->|"Step 1: Query parents\nFinal Step: Patch cols & diff-update"| BudgetDS
    RollupUtil -->|"Final Step: Patch cols & diff-update"| ParentDS
    Fn -->|"15 pages/step (created_time ASC,\nfilter_properties)"| TxDS
    SyncRes -->|"Upsert sync progress & nextState"| SyncsDB
```

### Sequence Diagram
```mermaid
sequenceDiagram
    autonumber
    participant Runtime as Notion Worker Runtime
    participant Sync as SyncFunction
    participant Util as rollup.ts
    participant Notion as Notion API

    Note over Runtime,Notion: Step 1 (state == undefined)
    Runtime->>Sync: execute(undefined, { notion })
    Sync->>Util: loadHierarchyLookups(notion, env)
    Util->>Notion: dataSources.query(CATEGORY_MAP_DS_ID)
    Util->>Notion: dataSources.query(BUDGET_CAT_DS_ID)
    Util-->>Sync: HierarchyLookups { mapToBudget, budgetToParent }

    loop Up to 15 pages (1,500 mapped transactions)
        Sync->>Notion: dataSources.query(FIN_TRANSACTIONS_DS_ID, start_cursor, filter_properties, sorts: created_time ASC)
        Notion-->>Sync: 100 transactions + next_cursor
        Sync->>Util: addRoundedAmount(totals, catId, monthKey, amount)
    end

    alt More transaction pages remain (has_more == true)
        Sync->>Sync: serializeSession(session)
        Sync-->>Runtime: buildSyncResult(syncID, "Aggregated N pages", hasMore: true, nextState)
        Runtime->>Sync: execute(nextState, { notion })
        Sync->>Sync: deserializeSession(nextState)
    else All transaction pages aggregated (has_more == false)
        Sync->>Util: ensureNumberColumnsExist(BUDGET_CAT_DS_ID, columns)
        Sync->>Util: ensureNumberColumnsExist(PARENT_BUDGET_CAT_DS_ID, columns)
        Sync->>Util: updateChangedCategoryTotals(BUDGET_CAT_DS_ID)
        Util->>Notion: dataSources.query(BUDGET_CAT_DS_ID)
        opt Only for pages where buildChangedNumberProperties != empty
            Util->>Notion: pages.update(page.id, changedProperties)
        end
        Sync->>Util: updateChangedCategoryTotals(PARENT_BUDGET_CAT_DS_ID)
        Util->>Notion: dataSources.query(PARENT_BUDGET_CAT_DS_ID)
        opt Only for pages where buildChangedNumberProperties != empty
            Util->>Notion: pages.update(page.id, changedProperties)
        end
        Sync-->>Runtime: buildSyncResult(syncID, summary, hasMore: false)
    end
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

    class SerializedRollupState {
        +string syncID
        +string cursor
        +number processedPages
        +Record~string, Record~string, number~~ budgetTotals
        +Record~string, Record~string, number~~ parentTotals
        +string[] allMonths
        +Record~string, string~ mapToBudget
        +Record~string, string~ budgetToParent
    }

    class ActiveRollupSession {
        +string syncID
        +string cursor
        +number processedPages
        +RollupTotals totals
        +HierarchyLookups lookups
    }

    class RollupUtils {
        +formatMonthKey(dateStr) string
        +addRoundedAmount(targetMap, catId, colKey, amount) void
        +ensureNumberColumnsExist(notion, dsId, columns) Promise~void~
        +buildChangedNumberProperties(page, pageTotals, columns) Record
        +updateChangedCategoryTotals(input) Promise~number~
        +loadHierarchyLookups(notion, env) Promise~HierarchyLookups~
    }

    class SyncTransactionRollupsModule {
        +SyncFunction(state, context) Promise~any~
        -getSyncEnv() RollupEnv
        -initOrResumeSession(notion, env, state) Promise~ActiveRollupSession~
        -aggregatePageBatch(notion, dsId, session) Promise~string~
        -queryTransactionPage(notion, dsId, cursor) Promise~QueryResponse~
        -accumulateTransaction(page, lookups, totals) void
        -finalizeCategoryRollups(notion, env, totals) Promise~number~
        -serializeSession(session) SerializedRollupState
        -deserializeSession(state) ActiveRollupSession
    }

    SyncDefinition --> SyncTransactionRollupsModule : invokes
    SyncTransactionRollupsModule --> RollupUtils : delegates diff updates & lookups
    SyncTransactionRollupsModule ..> ActiveRollupSession : manages
    ActiveRollupSession *-- RollupTotals
    ActiveRollupSession *-- HierarchyLookups
    SyncTransactionRollupsModule ..> SerializedRollupState : persists via nextState
```
