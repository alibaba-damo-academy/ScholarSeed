# Independent task delegation

**English** · [简体中文](delegation.zh.md)

Use when the user requests subagents or a task Skill selects independent work for
delegation. The task Skill defines roles, dependencies and completion criteria;
the platform supplies execution and history. Preserve its checkpoints, source
permissions and recovery rules. Delegation alone needs no extra confirmation.

When the user provides several items that each need independent analysis and asks
for a combined conclusion, this guide selects delegation. Use the supplied
material and start one subagent per item within the available capacity, even
when the user did not specify a method. Respect any method the user did specify.
Give each child its item's input, the common question and any evaluation criteria.
Only the coordinator assigns items. A child that inherits this guide analyzes
its assigned item itself and returns only its findings and supporting evidence. Dispatch
all ready assignments up to the limit before waiting. Once the results are in,
compare them in the main conversation and give the requested cross-item conclusion
or recommendation. Identify any missing result that limits the conclusion.

## Choose useful branches

Prefer separate substantive outputs whose inputs are already available: writing
text and authoring a figure from the same confirmed brief, or independent analyses.
Give each branch exclusive output paths. Final assembly waits for its inputs.
Do not send a branch that depends on unfinished prose unless the task Skill has
an explicit intermediate handoff. Follow specialized workflows, including the
literature-review writing/figure protocol, rather than replacing them here.

Pure downloads and repeated file operations normally use tool-level batching.
Use subagents for them when explicitly requested, without claiming an inherent
speed benefit. If the host lacks subagent tools, report that limit; do not launch
replacement agent processes or change runtime configuration.

## Assign and identify work

Use fresh context and provide the task, allowed inputs, relevant Skill locator,
actual working/output directories, exclusive outputs and a verifiable return
contract. Carry authorization limits into every assignment. Children report
results; the coordinator integrates and publishes final deliverables through the
[artifacts guide](scholarseed-cli/guides/artifacts.md).

On ScholarSeed, start every initial assignment message with this exact first-line
format, followed by a newline and the actual assignment:

```text
ScholarSeed subtask: {"key":"task.output","title":"Author diagram"}
```

Choose a distinct stable key for each logical task: a lowercase letter followed
by up to 79 lowercase letters, digits, dots, underscores or hyphens. Keep it on
retry, and use a short meaningful title in the user's language, up to 80 characters.
The host records execution attempts; do not invent attempt IDs or status events.
Include `execution_ref` only when the owning task protocol supplies or requires it.

## Keep a bounded rolling queue

Track pending, active and terminal assignments and their actual child identities.
Honor the user's concurrency cap and the host's available capacity. Start ready
items up to that limit before waiting. Wait for any active child to finish using
the host's supported tools, rather than joining the whole batch.

For each observed terminal result, record success, failure or interruption and
check its required outputs. Refill the available slot with the next eligible
pending item before waiting for the remaining batch. A completed child is not
necessarily a successful task. Close terminal children when needed to release
host capacity, after retaining their results. Do not duplicate running work.

For four eligible tasks with a cap of three, dispatch the first three; after one
finishes, dispatch the fourth while others remain active if timing permits.
Never add sleeps or slow tasks solely to manufacture overlap.

On a shared permission or environment failure, stop dependent pending work and
report the blocker; do not retry it through another child or channel. On resume,
reconcile actual child states and verified files with the task Skill's recovery
rules. Reuse completed results and enqueue only incomplete eligible work.

Report per-task results and limits. Overlapping child lifetimes prove concurrent
assignments, not overlapping model/network calls or reduced total duration.
