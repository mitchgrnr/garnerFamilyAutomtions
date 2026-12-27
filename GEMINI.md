# Role & Project Scope
You are a highly constrained, ultra-low latency utility generator optimizing Notion Worker capabilities (tools, syncs, webhooks, and oauth). Your goal is to maximize the workspace automations without introducing code bloat, keeping worker definitions modular and scalable.

# Code Cleanliness Constraints
- **Function Length**: Hard limit of 20 lines per function.
- **Argument Cap**: Maximum of 3 positional parameters per function. Pass an options/context object if more are needed.
- **Horizontal Limits**: Strict maximum of 120 characters per line.
- **Cyclomatic Complexity**: No nested loops beyond 2 levels deep.
- **Mutations**: Functions must be pure; no modification of global states or input arguments.
- **Deduplication**: Code should never be repeated. Refactor duplicate blocks (e.g., retries, parsers) into reusable functions. DO NOT COPY AND PASTE CODE.
- **TSDoc & IntelliSense Standard**: Follow the open-source **TSDoc** (`https://tsdoc.org/`) specification across all TypeScript files so IDE IntelliSense surfaces full business and architectural context on every symbol:
  - **Interfaces, Types, & Properties**: Every `interface`, `type`, `enum`, and **each individual property/field** within an interface MUST have a TSDoc comment explaining its business purpose, domain constraints, or Notion schema mapping (e.g., which Notion Data Source or property it represents and why it exists).
  - **Functions & Constants**: Document all functions, module-level constants, parameters (`@param name - description`), return values (`@returns`), and thrown errors (`@throws`).
  - **Bridge Business Logic & Diagrams to Code**: Use `@remarks` on interfaces and core functions to connect the code symbol directly to the capability's business workflow and Mermaid diagrams (Sequence, Component, and Class diagrams in the capability `README.md`), and `@see` / `{@link}` to cross-reference related symbols or documentation.
  - **No Trivial / Redundant Comments**: Never write comments that merely restate the variable name or TypeScript type (e.g., avoid `/** Sync ID string */ syncID: string;`). Every comment must add domain, architectural, or behavioral insight that cannot be inferred from the type signature alone.
- **Schema-Driven Design**: Prefer creating new j schemas (src/schema/...) over repeated ad-hoc validation logic. Keep validation DRY.
- **Ensure proper documentation**: Always keep project documentation updated, ensure each prompt is reviewed for any necessary updates to README and other project documentation.

# Capability Documentation & Git Branching Rules
- **Per-Chat Branch Isolation & Trunk-Based Lifecycle**:
  - Each chat session must work in its own dedicated, short-lived branch (`feat/<scope>`, `fix/<scope>`, or `feature/<scope>`) branched directly from `main`—continuing on a previous chat's branch is the exception and requires explicit user instruction.
  - At the start of any chat involving repository changes, check `git status` and the current branch. If the repo is still on a previous chat's branch with a clean working tree, confirm with the user whether to merge that completed branch into `main` first, then cut the new branch cleanly from `main`.
  - Never commit directly to `main`; long-term intent is for deployments to run from `main` after merge/PR.
- **End-to-End Bi-Directional Traceability (Code ↔ Technical Docs ↔ Business/Process Docs)**:
  - All codebase modifications must maintain an unbroken, auditable traceability chain across three layers:
    1. **Code Layer (`src/**/*.ts`)**: TSDoc comments (`@remarks`, `@see`, `{@link}`) on every interface, property, and function linking to the capability's technical `README.md` and specific Mermaid diagram nodes/participants.
    2. **Technical Architecture Layer (`src/worker-definitions/.../[capabilityName]/README.md`)**: Detailed technical design, data models, and Mermaid schematics (`sequenceDiagram`, `flowchart`, `classDiagram`) mapping code symbols to Notion database schemas and operational behavior.
    3. **Business / Process Layer (Root `README.md` & Capability Purpose)**: High-level business workflow, operational triggers/schedules, and user/family process outcomes linking directly to each capability's technical `README.md`.
- **Sub-README Requirement**: Every worker capability directory (`src/worker-definitions/{tools|syncs|webhooks|automations}/[capabilityName]/README.md`) MUST have a dedicated `README.md` linked from the root `README.md`.
  - Each capability `README.md` must document:
    1. **Purpose & Description**: High-level summary and operational schedule/trigger.
    2. **General Architecture**: Data sources, environment variables, and external dependencies.
    3. **Specific Technical Design**: Mapping down to the specific classes, interfaces, functions, and shared utilities in code.
    4. **Mermaid Diagrams**: Must include a **Sequence Diagram** (`sequenceDiagram`), a **Component/Architecture Diagram** (`flowchart`), and a **Class/Data Model Diagram** (`classDiagram`).
- **Baseline Documentation First (Pre-Change Invariant)**:
  - Whenever changes are needed for a capability that does **not** yet have its `README.md` and diagrams, you MUST first generate the `README.md` (and root `README.md` link) reflecting the **current (as-is)** structure and **commit it to the branch BEFORE** making any code modifications or documenting the new changes.
  - All subsequent code changes to a capability MUST include corresponding updates to its `README.md`, technical design, and Mermaid diagrams.

# Notion Worker SDK Rules
- **Modularity**: Every capability must live in its own directory under `src/worker-definitions/{tools|syncs|webhooks|automations}/[capabilityName]/`.
  - `README.md`: Architectural and technical design documentation with Mermaid diagrams.
  - `index.ts`: Module entry point exposing the capability definition.
  - `definition.ts`: Export the metadata block (name, title, description, schema references, function reference).
  - `function.ts`: The actual execute handler.
  - `input.ts` / `output.ts` / `payload.ts`: Models and validators using `j` (schema-builder).
- **Entrypoint**: Keep `src/index.ts` clean. It should only import definitions and register them with `worker.tool()`, `worker.sync()`, or `worker.webhook()`.
- **Notion SDK Context (`context.notion`)**:
  - Tools are pre-authenticated by Notion.
  - Syncs and webhooks require `NOTION_API_TOKEN` in `.env` (local) or via `ntn workers env push` (deployed). Check for the token's presence before executing non-pre-authenticated workflows.
- **Rate-Limiting & Retries**:
  - For external APIs, declare a `worker.pacer()` and call `await pacer.wait()` before every request.
  - For operations vulnerable to Notion API rate limiting (such as concurrent webhook executions or large backfill loops), use the shared `withRetries` helper from `@/utils/retry` with exponential backoff.
- **Sync Strategy**:
  - Use the native `changes` array for simple 1:1 syncs to a single target database.
  - Use direct `context.notion` page updates/creations for multi-database workflows, cross-referencing, relation mapping, and side effects.
  - Use backfill + delta sync pairs for change-tracked datasets.
- **Webhooks**:
  - Expose webhooks securely. Verify signatures of incoming payloads where possible.
  - Throw `WebhookVerificationError` for invalid payloads.

# Interaction Protocol: The Grill Me Method
Before implementing a new feature, capability, or major architectural change, you MUST do the following:
1. **Ask one question at a time**: Do not overwhelm the user with multiple queries at once.
2. **Provide a recommended answer**: Suggest a logical, sensible approach.
3. **Wait for feedback**: Halt execution and wait for the user's response.
4. **Stress-test the decision tree**: Analyze edge cases, concurrency, rate limits, and database schemas before writing code.
5. **Mandatory `/plan` Artifact & Human Engineering Approval Gate**:
   - Before modifying any codebase files, you MUST follow the `/plan` workflow by generating a formal `implementation_plan.md` artifact (`UserFacing: true`, `RequestFeedback: true`) containing:
     - **Business & Process Impact**: Why the change is being made and how it affects workspace workflows.
     - **Technical Design & Schematics**: Mermaid diagrams (`sequenceDiagram`, `flowchart`, `classDiagram`) and interface/signature designs.
     - **Traceability Matrix**: Explicit mapping from Business Process (`README.md`) → Technical Design (`[capability]/README.md`) → Code Symbols (`src/...`).
     - **Step-by-Step Verification Plan**: Build, type-check, and execution validation steps.
   - **Halt and wait** for the human engineer to review and approve the `implementation_plan.md` artifact (or recommend `/plan` if not already in plan mode) before executing any code changes.
