# `syncOnDemandTasks` Capability

## 1. Purpose & Description
- **Capability Key**: `syncOnDemandTasks`
- **Type**: Notion Worker Sync (`worker.sync`)
- **Schedule**: `"1d"` (Runs once daily)
- **Target Managed Database**: Shared `syncs` status database (`Sync ID` primary key)
- **Summary**: Queries all templates in **On Demand Tasks** (`ON_DEMAND_TASKS_DS_ID`) and ensures each template has an active (uncompleted) task instance in **The Diary** (`DIARY_DS_ID`). When a template has no tasks yet, it creates the first instance due today; when all existing instances are marked `"Done"`, it schedules the next instance based on the most recently completed task's due date plus the template's `Interval count` and `Interval unit`, and archives older completed instances.

---

## 2. General Architecture
### Data Sources & Environment Variables
| Environment Variable | Role | Key Properties Read / Written |
| :--- | :--- | :--- |
| `ON_DEMAND_TASKS_DS_ID` | On-demand recurring task templates | Reads `ID` (`unique_id`), `Task name` (`title`), `Interval count` (`number`), `Interval unit` (`select`: `hours`, `days`, `weeks`, `months`, `years`), `Start time` (`rich_text`), `Assigned people` (`people`), `Duration (min)` (`number`), and `Item type` / `Item Type` (`select`) |
| `DIARY_DS_ID` | The Diary target task database | Queries by `Template Task ID` prefix (`starts_with: "${templateId}_"`) and `Status` (`"Done"` vs not `"Done"`); writes new/updated task instances via `upsertTask` and archives older completed tasks (`archived: true`) |

### External & Shared Dependencies
- `@notionhq/client`: Notion API client (`Client`, `iteratePaginatedAPI`).
- `src/utils/date.ts`:
  - `getCentralDateStr(date)`: Formats a `Date` as `YYYY-MM-DD` in `America/Chicago`.
  - `getCentralDateTimeISO(dateStr, timeStr)`: Constructs a timezone-aware ISO datetime string (or date-only string).
  - `padTimeStr(timeStr)`: Normalizes `H:mm` to `HH:mm`.
- `src/utils/tasks.ts`:
  - `getTemplateUniqueId(page)`: Formats the template's `ID` (`PREFIX-123`) or falls back to `page.id`.
  - `upsertTask(notion, diaryDsId, options)`: Upserts the task instance in `DIARY_DS_ID`.
- `src/utils/syncResult.ts`: `buildSyncResult(syncID, state, hasMore)` status record builder.

---

## 3. Specific Technical Design
1. **`SyncFunction(state, { notion })`** ([function.ts](./function.ts)):
   - Reads `ON_DEMAND_TASKS_DS_ID` and `DIARY_DS_ID` from `process.env`.
   - Streams all templates from `ON_DEMAND_TASKS_DS_ID` via `iteratePaginatedAPI` and calls `processOnDemandTemplate(notion, { diaryDsId }, template)`.
   - Returns `buildSyncResult("syncOnDemandTasks", "synced", false)`.
2. **`processOnDemandTemplate(notion, context, template)`**:
   - Calls `findActiveOnDemandTask(notion, context.diaryDsId, templateId)` to check if an uncompleted task (`Status != "Done"`) already exists for `${templateId}_`. If one exists, returns immediately.
   - Calls `getCompletedTasksForTemplate(notion, context.diaryDsId, templateId)` to fetch all `"Done"` instances.
   - If no completed instances exist, calls `createFirstInstance(notion, context.diaryDsId, template)` to create an instance due today.
   - Otherwise, sorts completed instances by `Due date` descending, calls `createNextInstance({ notion, diaryDsId }, template, sorted[0])` to schedule the next occurrence, and calls `archiveOldCompletedTasks(notion, completed)` to archive all but the most recent completed task.

---

## 4. Architecture & Design Diagrams

### Component Architecture Diagram
```mermaid
flowchart TD
    subgraph Worker["Notion Worker: syncOnDemandTasks"]
        Def["SyncDefinition (definition.ts)"]
        Fn["SyncFunction (function.ts)"]
        Proc["processOnDemandTemplate (function.ts)"]
        Calc["calculateNextDueDate & getNextDueISO (function.ts)"]
        Archive["archiveOldCompletedTasks (function.ts)"]
        TaskUtil["Task Utilities (src/utils/tasks.ts)\n- getTemplateUniqueId\n- upsertTask"]
        DateUtil["Date Utilities (src/utils/date.ts)"]
        SyncRes["SyncResult Builder (src/utils/syncResult.ts)"]
    end

    subgraph Notion["Notion Data Sources"]
        OnDemandDS[("ON_DEMAND_TASKS_DS_ID\n(On Demand Tasks Templates)")]
        DiaryDS[("DIARY_DS_ID\n(The Diary)")]
        SyncsDB[("Managed Syncs DB")]
    end

    Def --> Fn
    Fn --> Proc
    Proc --> Calc
    Proc --> Archive
    Proc --> TaskUtil
    Calc --> DateUtil
    Fn -->|"Query templates"| OnDemandDS
    Proc -->|"Query active & completed tasks"| DiaryDS
    TaskUtil -->|"Find & create/update next task"| DiaryDS
    Archive -->|"Archive older completed tasks"| DiaryDS
    Fn --> SyncRes
    SyncRes -->|"Upsert sync status"| SyncsDB
```

### Sequence Diagram
```mermaid
sequenceDiagram
    autonumber
    participant Runtime as Notion Worker Runtime
    participant Sync as SyncFunction (syncOnDemandTasks)
    participant Tasks as src/utils/tasks.ts
    participant Notion as Notion API

    Runtime->>Sync: execute(state, { notion })
    loop For each template in ON_DEMAND_TASKS_DS_ID
        Sync->>Notion: dataSources.query(DIARY_DS_ID, starts_with templateId_ AND Status != "Done")
        Notion-->>Sync: activeTask | null
        opt activeTask == null
            Sync->>Notion: dataSources.query(DIARY_DS_ID, starts_with templateId_ AND Status == "Done")
            Notion-->>Sync: completedTasks[]
            alt completedTasks is empty
                Sync->>Tasks: createFirstInstance -> upsertTask(notion, DIARY_DS_ID, todayOptions)
                Tasks->>Notion: pages.create / pages.update
            else completedTasks has items
                Sync->>Sync: Sort completedTasks by Due date DESC & calculateNextDueDate
                Sync->>Tasks: createNextInstance -> upsertTask(notion, DIARY_DS_ID, nextOptions)
                Tasks->>Notion: pages.create / pages.update
                loop For each older completed task (index >= 1)
                    Sync->>Notion: pages.update(page_id, archived: true)
                end
            end
        end
    end
    Sync-->>Runtime: buildSyncResult("syncOnDemandTasks", "synced", false)
```

### Class & Data Model Diagram
```mermaid
classDiagram
    class SyncDefinition {
        +string name = "syncOnDemandTasks"
        +string schedule = "1d"
        +execute(state, context) Promise~any~
    }

    class OnDemandSyncContext {
        +string diaryDsId
    }

    class SyncOnDemandTasksModule {
        +SyncFunction(state, context) Promise~any~
        -calculateNextDueDate(prevDate, count, unit) Date
        -getNextDueISO(prevDueStr, template) string
        -findActiveOnDemandTask(notion, diaryDsId, templateTaskId) Promise~any~
        -getCompletedTasksForTemplate(notion, diaryDsId, templateTaskId) Promise~any[]~
        -archiveOldCompletedTasks(notion, completedTasks) Promise~void~
        -createFirstInstance(notion, diaryDsId, template) Promise~void~
        -createNextInstance(context, template, lastCompleted) Promise~void~
        -processOnDemandTemplate(notion, context, template) Promise~void~
    }

    class TasksUtilityModule {
        +getTemplateUniqueId(page) string
        +findExistingTask(notion, diaryDsId, templateTaskId) Promise~any~
        +buildProperties(options) any
        +upsertTask(notion, diaryDsId, options) Promise~void~
    }

    SyncDefinition --> SyncOnDemandTasksModule : invokes
    SyncOnDemandTasksModule ..> OnDemandSyncContext : uses
    SyncOnDemandTasksModule --> TasksUtilityModule : delegates template ID & upsert
```
