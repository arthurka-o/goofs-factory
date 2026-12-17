# Agent sessions

The in-app agent: durable sessions, the workspace tools, the approvals and the resumable codemode
batches. `AgentService` is the entry point; `service.rs` holds its methods, `tools.rs` the typed
tool calls, `permissions.rs` the rules, `codemode.rs` the confined VM and `snapshots.rs` the
snapshots, the diff and the undo.

## Sessions

| method | what it does |
|---|---|
| `create_session(kind, title, model)` | stores a session in SQLite |
| `session(id)` | the session with its transcript |
| `list_sessions()` | every session of the profile |
| `send_message(id, content)` | appends a user message and runs the turn |
| `queue_message(id, content)` | queues a message; it runs when the session is free |
| `cancel_session(id)` | drops the queue and stops the turn at the next boundary |
| `steer_session(id, content)` | joins the transcript and the next model call |
| `resume(id)` | re-enters the saved turn boundary; pending decisions stay pending |

The transcript, the pending decisions, the queue and the turn state live in SQLite: the keys are
`agent.approval.<id>`, `agent.queue.<session>` and `agent.turn.<session>`.

## The tools

`WorkspaceTool` is the typed call the model asks for: `ReadFile`, `WriteFile`, `ListFiles`,
`Delete`, `Move`, `ValidateGoof`, `TestGoof`, `PreviewGoof`, `ApplyGoof` and `ModelComplete`.

Every path is confined to the workspace root: no traversal, no symlink, no absolute path, and the
names that hold app state, the database or secrets are denied. The largest file is 1 MiB.

## The rules

`permissions.rs` holds the ordered action and resource rules; `PermissionPolicy::decide`
evaluates deny over ask over allow and denies an action without a rule. A release build allows
reads, listings, validations, tests and model calls, asks for writes, deletes, moves, previews
and applies, and denies the shell. Developer mode asks for the shell instead of denying it.

A call that asks for a decision waits: the session goes to `WaitingApproval`, the decision is
stored with the exact action, resource and workspace digest, and the turn continues when the user
decides. A decision whose digest no longer matches the workspace is stale: the call asks again.

## The workspace

| method | what it does |
|---|---|
| `workspace_tree()` | the files of the workspace |
| `workspace_read(path)` | reads one file |
| `workspace_write(path, content)` | writes one file after a snapshot |
| `workspace_diff(path)` | the diff between the last snapshot and the file |
| `workspace_undo(path)` | restores the content the file held before the last change |
| `workspace_apply(session, tool)` | runs one tool through the gate; an ask returns the pending decision |

The snapshots live in the `workspace_snapshots` table of the profile, never in the workspace.

## The codemode

A codemode batch is a model authored Psychoscript program that batches the tools. The program runs
in a confined VM: the tools are the only globals, there is no ambient file, network or timer access,
and the VM limits bound the source, the steps, the heap, the logs and the result.

`start_codemode(session, program)` runs the program. A call that asks for a decision suspends the
run: the VM bytes and the pending call go to the `codemode_snapshots` table and the session waits.
`approve_codemode(id, allow)` resumes it; the approved call runs once under its effect id, and a
changed workspace asks again instead of running.

The snapshots carry the build stamp and the tool contract version. After an app update or a tool
contract change they do not resume: the batch is marked expired, the remaining execution is
cancelled, and the transcript and the completed workspace snapshots are kept.

## The model

`AgentModelBroker` is the seam: the managed gateway and the BYOK path sit behind it, and no
credential reaches a tool. `FakeModelBroker` is the deterministic broker of the test build; it
reads `tool {json}`, `codemode [program]` (one line, following lines, or a fenced block) and
`say <text>` directives from a prompt.

## The test channel

`register_test_methods(registry, service)` registers:

- `agent.session.create` / `list` / `get` / `message` / `queue` / `steer` / `cancel` /
  `resume` / `approve`
- `agent.approvals.list` / `decide`
- `agent.workspace.tree` / `read` / `write` / `diff` / `undo` / `apply`
- `agent.codemode.start` / `list` / `approve` / `cancel`

Session and approval parameters accept camelCase or snake_case keys; `sessionId`,
`approvalId`, `codemodeId`, `content`, `text`, `allow`, `decision` and `decidedBy` are
recognised.
