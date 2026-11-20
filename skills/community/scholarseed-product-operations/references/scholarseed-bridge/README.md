# ScholarSeed Bridge

**English** · [简体中文](README.zh.md)

Read before a Bridge call, not for local execution or the native plan tool.
Use the CLI `scholarseed-bridge`, through the authorized shell, never direct HTTP.
Run `scholarseed-bridge <capability> <operation> --json '<request JSON>'`.
Guides may describe an operation as `{"capability":"…","operation":"…","request":{…}}`:
the first two fields become command arguments; pass only the request object to
`--json`. For a large or multiline request, use `--request-file ./request.json`
or `--stdin` for business JSON. The request file must be UTF-8 JSON. Relative
request-file paths use the command's current directory, including after `cd`;
absolute paths are also accepted. The file must remain inside the authorized
working directory; parent traversal (`..`), symbolic links and reparse points
are rejected. This does not change path fields inside the business request.
File failures return a specific `bridge_request_file_*` error and `next_action`;
check the path, readability or encoding as directed, without recovering credentials.
The host supplies execution context; never read, print, copy or supply credentials.
Keep a blocking command alive and wait for that same process; do not restart it.
For an operation that may need an identical retry, choose a UUID with `--call-id`
before starting and reuse it only with identical input. Never automatically retry
a write whose outcome is unknown; retain its domain receipt and report the uncertainty.
The outer operation selects the endpoint; an inner `request.operation`, when
present, selects the mutation.

Read from [contracts/](contracts/) only the complete JSON record whose top-level
`capability` and `operation` match the intended call. Each `<capability>.jsonl`
line is one operation. Do not read the whole capability file or match a nested
mutation's operation instead. Use a JSON-aware selector when available, or locate
the matching record and read that entire line in bounded chunks if necessary;
do not truncate its schema, guidance or prerequisites. Do not install a tool just
to select a contract. Selection is a local read, not a Bridge invocation.

Use the record's request/response schemas, guidance and prerequisites. A reference
bundled with the running release is sufficient; do not make a preliminary help call.
Only if the operation is absent, the releases may differ, or the host reports a
stale contract, use `contract/describe` for that operation:

```sh
scholarseed-bridge contract describe --json '{"target_capability":"artifact","target_operation":"publish"}'
```

Use actual identifiers and inspect results. A schema or discovery result grants
no permission, bypasses no confirmation and is not a receipt. Never read credentials,
private state, settings files or databases to replace product operations. Report
unavailable tools, failed operations or incomplete contract reads; do not guess,
bypass the failure or claim success.
