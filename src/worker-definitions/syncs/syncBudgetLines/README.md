# `syncBudgetLines` Capability

## 1. Purpose & Description
- **Capability Key**: `syncBudgetLines`
- **Type**: Notion Worker Sync (`worker.sync`)
- **Schedule**: `"6h"` (Runs every 6 hours)
- **Target Managed Database**: Shared `syncs` status database (`Sync ID` primary key)
- **Summary**: Discovers monthly budget columns matching `YYYY-MM Budget` on the **Budget Lines** (`BUDGET_LINES_DS_ID`) data source, ensures those USD number columns exist on **Budget Categories** (`BUDGET_CAT_DS_ID`) and **Parent Budget Categories** (`PARENT_BUDGET_CAT_DS_ID`), aggregates line item amounts per category and parent category, and writes the rolled-up budget totals.

---

## 2. General Architecture
### Data Sources & Environment Variables
| Environment Variable | Role | Key Properties Read / Written |
| :--- | :--- | :--- |
| `BUDGET_LINES_DS_ID` | Source Budget Lines database | Reads `Budget Category` (relation) and all `YYYY-MM Budget` (number) columns |
| `CATEGORY_MAP_DS_ID` | Financial Category mapping table | Used by shared `loadHierarchyLookups` |
| `BUDGET_CAT_DS_ID` | Budget Categories rollup target | Reads `Parent Category` (relation); Dynamically creates & writes `YYYY-MM Budget` (number, dollar) |
| `PARENT_BUDGET_CAT_DS_ID` | Parent Budget Categories rollup target | Dynamically creates & writes `YYYY-MM Budget` (number, dollar) |

### External & Shared Dependencies
- `@notionhq/client`: Notion API client (`Client`, `iteratePaginatedAPI`).
- `src/utils/rollup.ts`:
  - `loadHierarchyLookups(notion, env)`: Builds in-memory lookup maps (`mapToBudget` and `budgetToParent`).
  - `ensureNumberColumnsExist(notion, dsId, columns)`: Verifies and patches missing `YYYY-MM Budget` dollar number columns onto a data source.
- `src/utils/retry.ts`: `withRetries(fn, tries)` exponential backoff wrapper.
- `src/utils/syncResult.ts`: `buildSyncResult(syncID, state, hasMore)` status record builder.

---

## 3. Specific Technical Design (Current Baseline)

### Execution Flow & Methods
1. **`SyncFunction(state, { notion })`** ([function.ts](./function.ts)):
   - Entrypoint registered in [definition.ts](./definition.ts) and exposed via [index.ts](./index.ts).
   - Calls `getBudgetLinesEnv()` and exits early if `BUDGET_LINES_DS_ID` is not configured.
   - Calls `discoverBudgetColumns(notion, env.BUDGET_LINES_DS_ID)` to find all property names matching `/^\d{4}-\d{2}\sBudget$/`.
   - Calls `loadHierarchyLookups(notion, env)` and `ensureNumberColumnsExist` for both `BUDGET_CAT_DS_ID` and `PARENT_BUDGET_CAT_DS_ID`.
   - Calls `aggregateBudgetLines(notion, env.BUDGET_LINES_DS_ID, lookups, budgetCols)` to sum line items into `budgetCatTotals` and `parentCatTotals`.
   - Calls `writeBudgetTotals` for both `BUDGET_CAT_DS_ID` and `PARENT_BUDGET_CAT_DS_ID`.
   - Returns `buildSyncResult(syncID, summary, false)`.
2. **`aggregateBudgetLines` / `accumulateLineColumns` / `accumulateBudgetAmount`**:
   - Iterates through all pages in `BUDGET_LINES_DS_ID`, extracts the related `Budget Category` ID and its `Parent Category` ID, and sums each `YYYY-MM Budget` column value into nested maps (`Map<categoryId, Map<columnName, number>>`).
3. **`writeBudgetTotals(notion, dsId, totalsMap, budgetCols)`**:
   - Queries all pages in the target category data source and calls `notion.pages.update` on every page with all `budgetCols` set to `{ number: val }`.

---

## 4. Architecture & Design Diagrams

### Component Architecture Diagram
```mermaid
flowchart TD
    subgraph Worker["Notion Worker: syncBudgetLines"]
        Def["SyncDefinition (definition.ts)"]
        Fn["SyncFunction (function.ts)"]
        RollupUtil["Rollup Utilities (src/utils/rollup.ts)"]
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
    RollupUtil -->|"Query parents & patch YYYY-MM Budget cols"| BudgetDS
    RollupUtil -->|"Patch YYYY-MM Budget cols"| ParentDS
    Fn -->|"Update all YYYY-MM Budget totals"| BudgetDS
    Fn -->|"Update all YYYY-MM Budget totals"| ParentDS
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
    Sync->>Util: ensureNumberColumnsExist(BUDGET_CAT_DS_ID, budgetCols)
    Sync->>Util: ensureNumberColumnsExist(PARENT_BUDGET_CAT_DS_ID, budgetCols)

    loop iteratePaginatedAPI over Budget Lines
        Sync->>Notion: dataSources.query(BUDGET_LINES_DS_ID)
        Notion-->>Sync: Budget Line pages
        Sync->>Sync: accumulateLineColumns(page, budgetCols, ctx)
    end

    Sync->>Notion: dataSources.query(BUDGET_CAT_DS_ID)
    loop Every Budget Category page
        Sync->>Notion: pages.update(page.id, all budgetCols)
    end

    Sync->>Notion: dataSources.query(PARENT_BUDGET_CAT_DS_ID)
    loop Every Parent Category page
        Sync->>Notion: pages.update(page.id, all budgetCols)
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

    class SyncBudgetLinesModule {
        +SyncFunction(state, context) Promise~any~
        -getBudgetLinesEnv() RollupEnv
        -discoverBudgetColumns(notion, dsId) Promise~string[]~
        -aggregateBudgetLines(notion, dsId, lookups, budgetCols) Promise~BudgetTotals~
        -accumulateLineColumns(page, cols, ctx) void
        -accumulateBudgetAmount(totalsMap, catId, col, amount) void
        -writeBudgetTotals(notion, dsId, totalsMap, budgetCols) Promise~void~
    }

    SyncDefinition --> SyncBudgetLinesModule : invokes
    SyncBudgetLinesModule ..> BudgetTotals : aggregates
```
