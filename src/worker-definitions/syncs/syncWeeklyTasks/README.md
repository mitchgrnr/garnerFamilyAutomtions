# `syncWeeklyTasks` Capability

## 1. Purpose & Description
- **Capability Key**: `syncWeeklyTasks`
- **Type**: Notion Worker Sync (`worker.sync`)
- **Schedule**: `"1d"` (Runs once daily)
- **Target Managed Database**: Shared `syncs` status database (`Sync ID` primary key)
- **Summary**: Queries the **Config** data source (`CONFIG_DS_ID`) for the `"weekly"` lookahead window, iterates over each date in that window (`America/Chicago` timezone), queries all recurring task templates in **Weekly Tasks** (`WEEKLY_TASKS_DS_ID`), and silently upserts matching weekday task instances into **The Diary** (`DIARY_DS_ID`) using `"notifications": { "mode": "silent" }` and property diff-checking (`hasTaskPropertiesChanged`) so assigned family members are not spammed with automated notifications.

---

## 2. General Architecture
### Data Sources & Environment Variables
| Environment Variable | Role | Key Properties Read / Written |
| :--- | :--- | :--- |
| `CONFIG_DS_ID` | Sync configuration table | Reads `Cadence type` (`"weekly"`) and `Lookahead days` (`number`, default `7`) |
| `WEEKLY_TASKS_DS_ID` | Weekly recurring task templates | Reads `ID` (`unique_id`), `Task name` (`title`), `<Weekday>` (`checkbox`), `<Weekday> Start Time` (`rich_text`), `Assigned people` (`people`), `Duration (min)` (`number`), and `Item Type` (`select`) |
| `DIARY_DS_ID` | The Diary target task database | Queries by `Template Task ID` (`rich_text`); writes `Task name`, `Template Task ID`, `Due date`, `Assignee`, `Duration (min)`, `Effort level (minutes)`, `Item Type`, and `Status` (`"Not started"` on creation) with `notifications: { mode: "silent" }` |

### External & Shared Dependencies
- `@notionhq/client`: Notion API client (`Client`, `iteratePaginatedAPI`).
- `src/utils/date.ts`:
  - `getCentralDateStr(date)`: Formats a `Date` as `YYYY-MM-DD` in `America/Chicago`.
  - `getCentralDayOfWeek(date)`: Returns the full English weekday name (e.g. `"Monday"`) in `America/Chicago`.
  - `getCentralDateTimeISO(dateStr, timeStr)`: Constructs a timezone-aware ISO datetime string (or date-only string).
  - `padTimeStr(timeStr)`: Normalizes `H:mm` to `HH:mm`.
- `src/utils/tasks.ts`:
  - `DiaryTaskOptions`, `DiaryAssigneeRef`, `SilentNotificationConfig`, `SILENT_NOTIFICATIONS`: Typed models and silent notification configuration.
  - `getLookaheadDays(notion, dsId, cadence)`: Reads lookahead days from `CONFIG_DS_ID`.
  - `getLookaheadDates(lookaheadDays)`: Generates the array of lookahead `Date` instances starting from today.
  - `getTemplateUniqueId(page)`: Formats the template's `ID` (`PREFIX-123`) or falls back to `page.id`.
  - `hasTaskPropertiesChanged(existingPage, options)`: Compares template properties against an existing Diary page to skip no-op updates.
  - `createPageSilently(notion, diaryDsId, properties)` & `updatePageSilently(notion, pageId, properties)`: Executes `POST /v1/pages` and `PATCH /v1/pages/:id` via `notion.request` with `notifications: { mode: "silent" }`.
  - `upsertTask(notion, diaryDsId, options)`: Diff-checked, silent upsert into `DIARY_DS_ID`.
- `src/utils/retry.ts`: `withRetries(fn)` exponential backoff helper.
- `src/utils/syncResult.ts`: `buildSyncResult(syncID, state, hasMore)` status record builder.

---

## 3. Specific Technical Design
1. **`SyncFunction(_state, { notion })`** ([function.ts](./function.ts)):
   - Reads `CONFIG_DS_ID`, `WEEKLY_TASKS_DS_ID`, and `DIARY_DS_ID` from `process.env`.
   - Calls `getLookaheadDays(notion, configDsId, "weekly")` and `getLookaheadDates(lookaheadDays)`.
   - Loops over each `date` in `dates`, computing `dateStr` and `weekday`, and streams all templates via `queryWeeklyTemplates(notion, weeklyDsId)`.
   - Invokes `processWeeklyTemplateForDate(notion, { diaryDsId, date, dateStr, weekday }, template)` for each template.
   - Returns `buildSyncResult("syncWeeklyTasks", "synced", false)`.
2. **`processWeeklyTemplateForDate(notion, context, template)`**:
   - Checks whether the template's checkbox property matching `context.weekday` is `true`.
   - Extracts `<Weekday> Start Time`, constructs `templateTaskId` as `${templateId}_${dateStr}`, and calls `upsertTask(notion, context.diaryDsId, options)`.
3. **`upsertTask(notion, diaryDsId, options)`** ([src/utils/tasks.ts](../../../utils/tasks.ts)):
   - Queries `DIARY_DS_ID` via `findExistingTask`.
   - When the task already exists, evaluates `hasTaskPropertiesChanged(existing, options)` and only calls `updatePageSilently` (`notifications: { mode: "silent" }`) if a template-managed field changed.
   - When the task does not exist, sets `Status: "Not started"` and calls `createPageSilently` (`notifications: { mode: "silent" }`).

---

## 4. Architecture & Design Diagrams

### Component Architecture Diagram
```mermaid
flowchart TD
    subgraph Worker["Notion Worker: syncWeeklyTasks"]
        Def["SyncDefinition (definition.ts)"]
        Fn["SyncFunction (function.ts)"]
        Proc["processWeeklyTemplateForDate (function.ts)"]
        TaskUtil["Task Utilities (src/utils/tasks.ts)\n- getLookaheadDays / getLookaheadDates\n- upsertTask\n- hasTaskPropertiesChanged\n- createPageSilently / updatePageSilently"]
        RetryUtil["Retry Utility (src/utils/retry.ts)"]
        DateUtil["Date Utilities (src/utils/date.ts)"]
        SyncRes["SyncResult Builder (src/utils/syncResult.ts)"]
    end

    subgraph Notion["Notion Data Sources"]
        ConfigDS[("CONFIG_DS_ID\n(Config)")]
        WeeklyDS[("WEEKLY_TASKS_DS_ID\n(Weekly Tasks Templates)")]
        DiaryDS[("DIARY_DS_ID\n(The Diary)")]
        SyncsDB[("Managed Syncs DB")]
    end

    Def --> Fn
    Fn --> TaskUtil
    Fn --> DateUtil
    Fn --> Proc
    Proc --> TaskUtil
    Proc --> DateUtil
    TaskUtil --> RetryUtil
    RetryUtil -->|"Query 'weekly' lookahead"| ConfigDS
    Fn -->|"Query templates"| WeeklyDS
    RetryUtil -->|"Find & silent create/update\n(notifications: { mode: 'silent' })"| DiaryDS
    Fn --> SyncRes
    SyncRes -->|"Upsert sync status"| SyncsDB
```

### Sequence Diagram
```mermaid
sequenceDiagram
    autonumber
    participant Runtime as Notion Worker Runtime
    participant Sync as SyncFunction (syncWeeklyTasks)
    participant Tasks as src/utils/tasks.ts
    participant Notion as Notion API

    Runtime->>Sync: execute(state, { notion })
    Sync->>Tasks: getLookaheadDays(notion, CONFIG_DS_ID, "weekly")
    Tasks->>Notion: dataSources.query(CONFIG_DS_ID, Cadence type == "weekly")
    Notion-->>Tasks: Lookahead days (default 7)
    Sync->>Tasks: getLookaheadDates(lookaheadDays)

    loop For each date in lookahead window
        Sync->>Notion: iteratePaginatedAPI(dataSources.query, WEEKLY_TASKS_DS_ID)
        Notion-->>Sync: Weekly template page
        opt template.properties[weekday].checkbox == true
            Sync->>Tasks: upsertTask(notion, DIARY_DS_ID, options)
            Tasks->>Notion: dataSources.query(DIARY_DS_ID, Template Task ID == key)
            alt Task exists
                Tasks->>Tasks: hasTaskPropertiesChanged(existing, options)
                opt At least one property changed
                    Tasks->>Notion: notion.request(PATCH /pages/{id}, { properties, notifications: { mode: "silent" } })
                end
            else Task does not exist
                Tasks->>Notion: notion.request(POST /pages, { parent, properties + Status: "Not started", notifications: { mode: "silent" } })
            end
        end
    end

    Sync-->>Runtime: buildSyncResult("syncWeeklyTasks", "synced", false)
```

### Class & Data Model Diagram
```mermaid
classDiagram
    class SyncDefinition {
        +string name = "syncWeeklyTasks"
        +string schedule = "1d"
        +execute(state, context) Promise~any~
    }

    class WeeklySyncContext {
        +string diaryDsId
        +Date date
        +string dateStr
        +string weekday
    }

    class DiaryTaskOptions {
        +string templateTaskId
        +string name
        +string dueISO
        +DiaryAssigneeRef[] assignees
        +number|null duration
        +string|null itemType
    }

    class SyncWeeklyTasksModule {
        +SyncFunction(state, context) Promise~any~
        -queryWeeklyTemplates(notion, dsId) AsyncIterable~any~
        -processWeeklyTemplateForDate(notion, context, template) Promise~void~
    }

    class TasksUtilityModule {
        +SILENT_NOTIFICATIONS : SilentNotificationConfig
        +getLookaheadDays(notion, dsId, cadence) Promise~number~
        +getLookaheadDates(lookaheadDays) Date[]
        +getTemplateUniqueId(page) string
        +findExistingTask(notion, diaryDsId, templateTaskId) Promise~any~
        +buildProperties(options) Record~string, any~
        +hasTaskPropertiesChanged(existingPage, options) boolean
        +createPageSilently(notion, diaryDsId, properties) Promise~void~
        +updatePageSilently(notion, pageId, properties) Promise~void~
        +upsertTask(notion, diaryDsId, options) Promise~void~
    }

    SyncDefinition --> SyncWeeklyTasksModule : invokes
    SyncWeeklyTasksModule ..> WeeklySyncContext : passes per date
    SyncWeeklyTasksModule --> TasksUtilityModule : delegates lookahead & silent upsert
    TasksUtilityModule ..> DiaryTaskOptions : validates & persists
```
