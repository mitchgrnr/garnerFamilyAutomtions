# `syncOnDemandTasks` Capability

## 1. Purpose & Description
- **Capability Key**: `syncOnDemandTasks`
- **Type**: Notion Worker Sync (`worker.sync`)
- **Schedule**: `"1d"` (Runs once daily)
- **Target Managed Database**: Shared `syncs` status database (`Sync ID` primary key)
- **Summary**: Queries all templates in **On Demand Tasks** (`ON_DEMAND_TASKS_DS_ID`) and ensures each template has an active (uncompleted) task instance in **The Diary** (`DIARY_DS_ID`). When a template has no tasks yet, it silently creates the first instance due today; when all existing instances are marked `"Done"`, it silently schedules the next instance based on the most recently completed task's due date plus the template's `Interval count` and `Interval unit` (using `"notifications": { "mode": "silent" }` and property diff-checking via `hasTaskPropertiesChanged`), and archives older completed instances.

---

## 2. General Architecture
### Data Sources & Environment Variables
| Environment Variable | Role | Key Properties Read / Written |
| :--- | :--- | :--- |
| `ON_DEMAND_TASKS_DS_ID` | On-demand recurring task templates | Reads `ID` (`unique_id`), `Task name` (`title`), `Interval count` (`number`), `Interval unit` (`select`: `hours`, `days`, `weeks`, `months`, `years`), `Start time` (`rich_text`), `Assigned people` (`people`), `Duration (min)` (`number`), and `Item type` / `Item Type` (`select`) |
| `DIARY_DS_ID` | The Diary target task database | Queries by `Template Task ID` prefix (`starts_with: "${templateId}_"`) and `Status` (`"Done"` vs not `"Done"`); writes new/updated task instances via `upsertTask` (`notifications: { mode: "silent" }`) and archives older completed tasks (`archived: true`) |

### External & Shared Dependencies
- `@notionhq/client`: Notion API client (`Client`, `iteratePaginatedAPI`).
- `src/utils/date.ts`:
  - `getCentralDateStr(date)`: Formats a `Date` as `YYYY-MM-DD` in `America/Chicago`.
  - `getCentralDateTimeISO(dateStr, timeStr)`: Constructs a timezone-aware ISO datetime string (or date-only string).
  - `padTimeStr(timeStr)`: Normalizes `H:mm` to `HH:mm`.
- `src/utils/tasks.ts`:
  - `DiaryTaskOptions`, `DiaryAssigneeRef`, `SilentNotificationConfig`, `SILENT_NOTIFICATIONS`: Typed models and silent notification configuration.
  - `getTemplateUniqueId(page)`: Formats the template's `ID` (`PREFIX-123`) or falls back to `page.id`.
  - `hasTaskPropertiesChanged(existingPage, options)`: Compares template properties against an existing Diary page to skip no-op updates.
  - `createPageSilently(notion, diaryDsId, properties)` & `updatePageSilently(notion, pageId, properties)`: Executes `POST /v1/pages` and `PATCH /v1/pages/:id` via `notion.request` with `notifications: { mode: "silent" }`.
  - `upsertTask(notion, diaryDsId, options)`: Diff-checked, silent upsert into `DIARY_DS_ID`.
- `src/utils/retry.ts`: `withRetries(fn)` exponential backoff helper.
- `src/utils/syncResult.ts`: `buildSyncResult(syncID, state, hasMore)` status record builder.

---

## 3. Specific Technical Design
1. **`SyncFunction(_state, { notion })`** ([function.ts](./function.ts)):
   - Reads `ON_DEMAND_TASKS_DS_ID` and `DIARY_DS_ID` from `process.env`.
   - Streams all templates from `ON_DEMAND_TASKS_DS_ID` via `iteratePaginatedAPI` and calls `processOnDemandTemplate(notion, { notion, diaryDsId }, template)`.
   - Returns `buildSyncResult("syncOnDemandTasks", "synced", false)`.
2. **`processOnDemandTemplate(notion, context, template)`**:
   - Calls `findActiveOnDemandTask(notion, context.diaryDsId, templateId)` (wrapped in `withRetries`) to check if an uncompleted task (`Status != "Done"`) already exists for `${templateId}_`. If one exists, returns immediately.
   - Calls `getCompletedTasksForTemplate(notion, context.diaryDsId, templateId)` (wrapped in `withRetries`) to fetch all `"Done"` instances.
   - If no completed instances exist, calls `createFirstInstance(notion, context.diaryDsId, template)` to silently create an instance due today.
   - Otherwise, sorts completed instances by `Due date` descending, calls `createNextInstance(context, template, sorted[0])` to silently schedule the next occurrence, and calls `archiveOldCompletedTasks(notion, completed)` to archive all but the most recent completed task.
3. **`upsertTask(notion, diaryDsId, options)`** ([src/utils/tasks.ts](../../../utils/tasks.ts)):
   - Queries `DIARY_DS_ID` via `findExistingTask`.
   - When the task already exists, evaluates `hasTaskPropertiesChanged(existing, options)` and only calls `updatePageSilently` (`notifications: { mode: "silent" }`) if a template-managed field changed.
   - When the task does not exist, sets `Status: "Not started"` and calls `createPageSilently` (`notifications: { mode: "silent" }`).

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
        TaskUtil["Task Utilities (src/utils/tasks.ts)\n- getTemplateUniqueId\n- upsertTask\n- hasTaskPropertiesChanged\n- createPageSilently / updatePageSilently"]
        RetryUtil["Retry Utility (src/utils/retry.ts)"]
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
    Proc --> RetryUtil
    Archive --> RetryUtil
    TaskUtil --> RetryUtil
    Calc --> DateUtil
    Fn -->|"Query templates"| OnDemandDS
    RetryUtil -->|"Query active & completed tasks,\narchive old tasks, & silent create/update\n(notifications: { mode: 'silent' })"| DiaryDS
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
                Tasks->>Notion: notion.request(POST/PATCH /pages, { ..., notifications: { mode: "silent" } })
            else completedTasks has items
                Sync->>Sync: Sort completedTasks by Due date DESC & calculateNextDueDate
                Sync->>Tasks: createNextInstance -> upsertTask(notion, DIARY_DS_ID, nextOptions)
                Tasks->>Notion: notion.request(POST/PATCH /pages, { ..., notifications: { mode: "silent" } })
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
        +Client notion
        +string diaryDsId
    }

    class DiaryTaskOptions {
        +string templateTaskId
        +string name
        +string dueISO
        +DiaryAssigneeRef[] assignees
        +number|null duration
        +string|null itemType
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
        +SILENT_NOTIFICATIONS : SilentNotificationConfig
        +getTemplateUniqueId(page) string
        +findExistingTask(notion, diaryDsId, templateTaskId) Promise~any~
        +buildProperties(options) Record~string, any~
        +hasTaskPropertiesChanged(existingPage, options) boolean
        +createPageSilently(notion, diaryDsId, properties) Promise~void~
        +updatePageSilently(notion, pageId, properties) Promise~void~
        +upsertTask(notion, diaryDsId, options) Promise~void~
    }

    SyncDefinition --> SyncOnDemandTasksModule : invokes
    SyncOnDemandTasksModule ..> OnDemandSyncContext : uses
    SyncOnDemandTasksModule --> TasksUtilityModule : delegates template ID & silent upsert
    TasksUtilityModule ..> DiaryTaskOptions : validates & persists
```
