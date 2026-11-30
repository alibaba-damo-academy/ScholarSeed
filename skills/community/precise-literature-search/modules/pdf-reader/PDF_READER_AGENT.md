# PDF evidence handoff

Run the single `batch_argv` returned by `stage.py reading` in the currently
activated task turn. Do not spawn another reader or write outcomes yourself.

The batch uses Serve to generate or reuse L1 from the exact authorized document
revision. It writes a manifest-bound outcome, with original excerpts and L1
notes kept distinct. If the product rejects a request, report the stage error;
do not synthesize missing L1 from metadata or bypass the product gate.

After a successful batch, run the returned completion command. See the
[batch contract](MODULE.md#l1-handoff) and [reading outcomes](../../references/reading-outcome.md).
