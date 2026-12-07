# Switch between two project PDFs

WORK.PDF.01 covers a project with two different, readable attachments. Bind the run to a real candidate and project. Import the following repository inputs and retain each resulting literature ID and attachment ID.

| Document | Repository input | SHA-256 | Expected page |
| --- | --- | --- | --- |
| A | [multipage.pdf](../../../examples/projects/pdf-multipage/files/multipage.pdf) | 255322ad540ce1297af7252a4a807eb8f56c7a847e29347cc76229d4066a672d | 8 of 10 |
| B | [sample.pdf](../../../examples/projects/evaluation/files/sample.pdf) | ebcb3b918e0367e4d5715efe7628ff5a9e6701fc89a163776270d49700d74a36 | 2 of 2 |

## Functional

Open A at page 8, then B at page 2 in the same project. Bind each imported literature and attachment ID to the active reader's document identity. Observe the requested page in the reader viewport and capture a screenshot. Preserve the navigation request and raw receipt before checking them. The receipt and toolbar alone cannot establish a visible page. Finish daily verification after B/2.

## Tool acceptance

Use the same two opens. Retain A's page tool before switching. While B is active, invoke the retained tool for page 1. Require an explicit rejection of the old binding and verify B/2 and A/8 in their respective readers. Return to B/2, discover its current page tool again, invoke it for page 1, verify B/1 in the visible reader, and return to A to verify A/8. Close both readers and verify that fresh discovery no longer lists the PDF page tool.

Exercise both product entry points. Submit a built-in assistant turn while A is visible, then switch to B before the model calls `workbench/invoke_tool`. Preserve the model-visible reply with its request ID. The trusted bridge must return `status=failed` with `context_changed` (or `tool_unavailable` when the tool is withdrawn). Verify B remains on page 2.

For native WebMCP, invoke the actual handle captured on A and, after closing both readers, the handle captured on B. Preserve exactly one outcome per invocation. A returned receipt must report `status=failed` and either `context_changed` or `tool_unavailable`. If Electron withdraws the owning frame before callback dispatch, require a DOMException named `InvalidStateError` with the exact message `Target frame is detached.` at the invocation site. Verify both readers remain closed after the second rejection.

An observed wrong document or page, an accepted stale call, a reader reappearing or a tool remaining registered after close is FAIL. A communication error, an unrecognized rejection or missing evidence is INSUFFICIENT unless an independent observation proves a contradiction. Keep the historical stale-navigation failure and the earlier frozen structured-only assessment with their original revisions.
