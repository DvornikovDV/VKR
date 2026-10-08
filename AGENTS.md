# AGENTS.md - Repository Rules for VKR SCADA Monorepo

## Scope

These instructions apply to the whole repository. More specific `AGENTS.md` files refine the rules for their subtree.

## Active Architecture

- `/client`: React SPA shell for the public zone, Admin Hub, User Hub, and the only product Dashboard.
- `client\src\features\dashboard`: SPA-native Dashboard feature inside `client`.
- `/constructor`: Diagram and binding authoring module.
- `/cloud_server`: Cloud backend for auth, storage, aggregation, and runtime signals.
- `/edge_server`: Centralized supervisor daemon on VPS that isolates polling contexts per Object, talks to industrial devices over network, and forwards telemetry to Cloud.

## Communication & Writing Rules

- Always answer the user in Russian.
- When using an English term in explanations, add a Russian gloss or translation at least once nearby.
- Documentation files must be written in English unless the user explicitly requests otherwise.
- Code, identifiers, and code comments must be written in English.
- Do not use anthropomorphic language, do not apologize, and do not promise to 'learn'. Acknowledge technical corrections dryly and proceed.

## Prompt Writing

When writing a prompt, task brief, or handoff for a skill, agent, or another conversation:

- State the requested outcome and deliverable clearly.
- Include context that can affect the result; prefer references to relevant repository files over repeating their contents, and ensure the recipient can access those references.
- State scope, hard constraints, relevant invariants, unresolved decisions or assumptions, and observable success criteria when they matter to the task.
- Keep the prompt concise without omitting facts needed for a reliable result. Use headings, examples, and other structure only when they improve clarity or match the user's requested format; do not impose a universal template or separators.
- **Do not repeat general instructions, workflow rules, or constraints that are already owned by the invoked skill (in its SKILL.md). Rely on the skill's own documentation for its internal behavior.**
- **Do supply specific, concrete task inputs (e.g., exact file paths, specific task IDs, known blockers, or unique edge-cases) that the skill needs as context to execute this particular invocation effectively.**
- Ask for observable outcomes and supporting evidence, not hidden reasoning.

## Non-Negotiable Rules

1. Keep module boundaries strict. Reuse code across modules only through an API or a package.
2. Do not introduce global state through `window.*` or `global.*`, except for short-lived local debugging that is clearly isolated.
3. Never hardcode secrets, tokens, credentials, URLs, or IP addresses. Use environment variables or configuration.
4. Before answering technical questions, proposing architecture, or planning slices concerning a module, you MUST locate and read the module's `AGENTS.md` and related docs. Do not make assumptions without consulting the repository's documentation.
5. Do not put AI-maintenance notes, `.gitignore` details, or local machine notes into README files.
6. Do not read `Note.md` files.
7. Use Windows-compatible shell commands only. PowerShell does not support `&&`; use `cmd /c "cmd1 & cmd2"` for chaining.
8. If a `SKILL.md`, script, or repo instruction provides an exact command to run, execute it as written unless there is a clear safety issue.
9. Never set `BypassSandbox: true` for local dev/test commands (like `npm run test` or `git status`) on the first try. Escalate only if Standard Sandbox Mode explicitly blocks execution.
10. Strictly use native tools (`grep_search`, `view_file`, `list_dir`) for filesystem operations. Do not run `grep`, `findstr`, `cat`, or `ls` via the terminal.
11. Always run `view_file` immediately before `replace_file_content` to guarantee correct text targeting and line numbers.
12. Unit tests must be fully isolated. When testing Mongoose services, never connect to a real DB; use `vi.mock()` with a factory that implements `Object.assign` for proper model instantiation.
13. All draft/cursed specification documents must be placed exclusively in the `/doc_cursed` directory.
14. Never propose a slice, plan, or UI change without running `view_file` or `grep_search` to confirm the exact current state of the affected source files.

## Working Style

- Prefer small, surgical changes over broad rewrites.
- Keep each module autonomous.
- Before editing a subtree, read the nearest local `AGENTS.md` and `FILE_MAP.md` if present.
- Preserve existing architecture and naming unless the task explicitly asks for refactoring.
- Treat `specs/**/tasks.md` as local planning artifacts for a solo + AI-agent workflow; keep them untracked in git unless explicitly requested otherwise.
- Prefer one cohesive batch patch when requested tasks touch the same behavior surface.
- Before writing documentation or another substantial text block, prepare the complete intended block first, then apply it in one patch instead of editing it line by line.

## Windows Sandbox Recovery

- After a confirmed Windows sandbox failure, use `require_escalated` for safe repository-local read, search, diff, format, and test commands instead of repeatedly retrying them in the sandbox.
- Treat destructive commands, network access, dependency installation, reset operations, and writes outside the repository as separate actions that require explicit approval.
- Do not use sandbox recovery as justification to broaden command scope or bypass approval for unrelated operations.

## Validation Rules

- Validate system behavior, business rules, data integrity, contracts, concurrency, persistence, and runtime lifecycle with automated tests.
- Validate visual UI qualities manually, including appearance, layout, spacing, copy presentation, canvas rendering quality, and interaction feel.
- Do not add automated tests that assert decorative UI structure or styling when the underlying behavior is unchanged.
- UI-facing automated tests are appropriate only when they prove non-visual behavior such as routing, submitted payloads, state transitions, permissions, error handling, or API orchestration.
- Do not replace a focused deterministic behavior test with a browser-driven end-to-end flow that depends on login, seeded accounts, timing, or unrelated services.
- Do not automate a manual browser smoke merely to reproduce actions that are more reliably and directly verified by behavioral tests; keep browser smoke focused on visual and human interaction checks.

## Project Documentation

- `/doc_cursed`: Drafts of mechanics (not all active/implemented).
- `/doc`: Architectural sketches (not all up to date).
- `/specs`: Development specifications (more fundamental) and slice plans (fixes, new mechanics, refactors).
- `ARCHITECTURE.md`: Global architecture overview.

## Local AGENTS.md Paths

Read the nearest applicable file before editing code in that area:

- `/client/AGENTS.md`
- `/client/src/features/dashboard/AGENTS.md`
- `/constructor/AGENTS.md`
- `/cloud_server/AGENTS.md`
- `/edge_server/AGENTS.md`
