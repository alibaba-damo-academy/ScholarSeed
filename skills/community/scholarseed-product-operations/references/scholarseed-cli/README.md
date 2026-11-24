# ScholarSeed Bridge

**English** · [简体中文](README.zh.md)

Read before a Bridge call, not for local execution or the native plan tool.
Use the CLI `scholarseed-cli`, through the authorized shell, never direct HTTP.
Run `scholarseed-cli <capability> <operation> --json '<request JSON>'`.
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

Find capabilities with `scholarseed-cli --help` and operations with
`scholarseed-cli <capability> --help`. The selected operation's `--help`
provides its request fields, types, defaults, constraints, prerequisites,
confirmation and a validated example. These commands work offline.

```sh
scholarseed-cli artifact publish --help
```

Use actual identifiers and then inspect the receipt. Serve checks the live
conversation, permissions and target resources when the command runs. Use
`error`, `validation_errors` and `next_action` to report or correct a failed
request. Wait for any confirmation the operation presents.
