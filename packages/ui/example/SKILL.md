---
name: method-comparison
version: 1.0.0
description: Let the user choose comparison dimensions first, then organize the paper method comparison within the user-confirmed scope.
---

# Method comparison

First read the host component catalog and look up `methods.comparison`. Use the
component request entry to present candidate comparison dimensions and wait for
the confirmation result; candidates are determined by the current papers'
content, and preview samples must not be treated as real evidence.

After the user confirms on the card, continue the method comparison directly
with the returned `selected` dimensions without asking for textual confirmation
again. On cancellation or request failure, do not pretend a confirmation was
received, and do not perform save or library-ingestion operations.
