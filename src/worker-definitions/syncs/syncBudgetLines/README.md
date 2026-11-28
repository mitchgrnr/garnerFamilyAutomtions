# `syncBudgetLines` Capability

## 1. Purpose & Description
- **Capability Key**: `syncBudgetLines`
- **Type**: Notion Worker Sync (`worker.sync`)
- **Schedule**: `"6h"` (Runs every 6 hours)
- **Target Managed Database**: Shared `syncs` status database (`Sync ID` primary key)
- **Summary**: Discovers monthly budget columns matching `YYYY-MM Budget` on the **Budget Lines** (`BUDGET_LINES_DS_ID`) data source, ensures those USD number columns exist on **Budget Categories** (`BUDGET_CAT_DS_ID`) and **Parent Budget Categories** (`PARENT_BUDGET_CAT_DS_ID`), aggregates line item amounts per category and parent category, and writes only changed budget totals using the shared diff-check utility.

---

## 2. General Architecture
### Data Sources & Environment Variables
| Environment Variable | Role | Key Properties Read / Written |
| :--- | :--- | :--- |
| `BUDGET_LINES_DS_ID` | Source Budget Lines database | Reads `Budget Category` (relation) and all `YYYY-MM Budget` (number) columns |
| `CATEGORY_MAP_DS_ID` | Financial Category mapping table | Used by shared `loadHierarchyLookups` |
| `BUDGET_CAT_DS_ID` | Budget Categories rollup target | Reads `Parent Category` (relation) and existing `YYYY-MM Budget` numbers; creates missing columns & diff-updates changed totals |
| `PARENT_BUDGET_CAT_DS_ID` | Parent Budget Categories rollup target | Reads existing `YYYY-MM Budget` numbers; creates missing columns & diff-updates changed totals |

### External & Shared Dependencies
- `@notionhq/client`: Notion API client (`Client`, `iteratePaginatedAPI`).
- `src/utils/rollup.ts`:
  - `loadHierarchyLookups(notion, env)`: Builds in-memory lookup maps (`mapToBudget` and `budgetToParent`).
  - `ensureNumberColumnsExist(notion, dsId, columns)`: Verifies and patches missing `YYYY-MM Budget` dollar number columns onto a data source.
  - `addRoundedAmount(targetMap, catId, colKey, amount)`: Accumulates 2-decimal rounded currency amounts into nested maps.
  - `updateChangedCategoryTotals({ notion, dsId, totalsMap, columns })` & `buildChangedNumberProperties(page, pageTotals, columns)`: Shared diff-checking batch updater that only calls `notion.pages.update` when a category page's monthly budget values actually differ from current values in Notion.
- `src/utils/retry.ts`: `withRetries(fn, tries)` exponential backoff wrapper.
- `src/utils/syncResult.ts`: `buildSyncResult(syncID, state, hasMore)` status record builder.

---

## 3. Specific Technical Design

### Execution Flow & Methods
1. **`SyncFunction(state, { notion })`** ([function.ts](./function.ts)):
   - Entrypoint registered in [definition.ts](./definition.ts) and exposed via [index.ts](./index.ts).
   - Calls `getBudgetLinesEnv()` and exits early if `BUDGET_LINES_DS_ID` is not configured.
   - Calls `discoverBudgetColumns(notion, env.BUDGET_LINES_DS_ID)` to find all property names matching `/^\d{4}-\d{2}\sBudget$/`.
   - Calls `loadHierarchyLookups(notion, env)` and `ensureNumberColumnsExist` for both `BUDGET_CAT_DS_ID` and `PARENT_BUDGET_CAT_DS_ID`.
   - Calls `aggregateBudgetLines(notion, env.BUDGET_LINES_DS_ID, lookups, columns)` to sum line items into `budgetCatTotals` and `parentCatTotals` via `addRoundedAmount`.
   - Calls `writeChangedBudgetTotals(notion, env, totals, columns)` which delegates to the shared `updateChangedCategoryTotals` utility in `src/utils/rollup.ts`.
   - Returns `buildSyncResult(syncID, summary, false)`.
2. **`writeChangedBudgetTotals(notion, env, totals, columns)`**:
   - Invokes `updateChangedCategoryTotals` on `BUDGET_CAT_DS_ID` and `PARENT_BUDGET_CAT_DS_ID`, skipping `notion.pages.update` for any category whose budget totals have not changed.

---

## 4. Architecture & Design Diagrams

### Component Architecture Diagram
```mermaid
flowchart TD
    subgraph Worker["Notion Worker: syncBudgetLines"]
        Def["SyncDefinition (definition.ts)"]
        Fn["SyncFunction (function.ts)"]
        RollupUtil["Rollup Utilities (src/utils/rollup.ts)\n- loadHierarchyLookups\n- ensureNumberColumnsExist\n- addRoundedAmount\n- updateChangedCategoryTotals"]
        RetryUtil["Retry Utility (src/utils/retry.ts)"]
        SyncRes["SyncResult Builder (src/utils/syncResult.ts)"]
    end

    subgraph Notion["Notion Data Sources"]
        LinesDS[("BUDGET_LINES_DS_ID\n(Budget Lines)")]
        BudgetDS[("BUDGET_CAT_DS_ID\n(Budget Categories)")]
        ParentDS[("PARENT_BUDGET_CAT_DS_ID\n(Parent Budget Categories)")]
        SyncsDB[("Managed Syncs DB")]
    end

    Def --> Fn
    Fn --> RollupUtil
    Fn --> RetryUtil
    Fn --> SyncRes
    Fn -->|"Discover cols & query line items"| LinesDS
    RollupUtil -->|"Query parents, patch cols & diff-update"| BudgetDS
    RollupUtil -->|"Patch cols & diff-update"| ParentDS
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
    Sync->>Notion: GET data_sources/{BUDGET_LINES_DS_ID}
    Notion-->>Sync: Schema properties (discover YYYY-MM Budget cols)
    Sync->>Util: loadHierarchyLookups(notion, env)
    Util-->>Sync: HierarchyLookups { mapToBudget, budgetToParent }
    Sync->>Util: ensureNumberColumnsExist(BUDGET_CAT_DS_ID, columns)
    Sync->>Util: ensureNumberColumnsExist(PARENT_BUDGET_CAT_DS_ID, columns)

    loop iteratePaginatedAPI over Budget Lines
        Sync->>Notion: dataSources.query(BUDGET_LINES_DS_ID)
        Notion-->>Sync: Budget Line pages
        Sync->>Util: addRoundedAmount(totals, catId, col, amt)
    end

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

    class BudgetTotals {
        +Map~string, Map~string, number~~ budgetCatTotals
        +Map~string, Map~string, number~~ parentCatTotals
    }

    class RollupUtils {
        +addRoundedAmount(targetMap, catId, colKey, amount) void
        +ensureNumberColumnsExist(notion, dsId, columns) Promise~void~
        +buildChangedNumberProperties(page, pageTotals, columns) Record
        +updateChangedCategoryTotals(input) Promise~number~
        +loadHierarchyLookups(notion, env) Promise~HierarchyLookups~
    }

    class SyncBudgetLinesModule {
        +SyncFunction(state, context) Promise~any~
        -getBudgetLinesEnv() RollupEnv
        -discoverBudgetColumns(notion, dsId) Promise~string[]~
        -aggregateBudgetLines(notion, dsId, lookups, budgetCols) Promise~BudgetTotals~
        -accumulateLineColumns(page, cols, ctx) void
        -writeChangedBudgetTotals(notion, env, totals, columns) Promise~number~
    }

    SyncDefinition --> SyncBudgetLinesModule : invokes
    SyncBudgetLinesModule --> RollupUtils : delegates diff updates & rounding
    SyncBudgetLinesModule ..> BudgetTotals : aggregates
```
