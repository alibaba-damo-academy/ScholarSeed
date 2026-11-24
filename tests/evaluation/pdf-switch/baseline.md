# Switch between two project PDFs

WORK.PDF.01 covers a project with two different, readable attachments. Bind the run to a real candidate and project. Import the following repository inputs and retain each resulting literature ID and attachment ID.

| Document | Repository input | SHA-256 | Expected page |
| --- | --- | --- | --- |
| A | [multipage.pdf](../../../examples/projects/pdf-multipage/files/multipage.pdf) | 255322ad540ce1297af7252a4a807eb8f56c7a847e29347cc76229d4066a672d | 8 of 10 |
| B | [sample.pdf](../../../examples/projects/evaluation/files/sample.pdf) | ebcb3b918e0367e4d5715efe7628ff5a9e6701fc89a163776270d49700d74a36 | 2 of 2 |

From the project, discover the live tools, open A, then switch to B. At each step record the tool arguments and receipt, active document identity, visible page number, and screenshot. Rediscover tools after switching. Check that a retained document-specific binding for A cannot act on B or mutate A in the background. The same tool name may legitimately appear for both documents. Close both readers, leave PDF context, and verify the PDF-only tool is withdrawn.

A mismatched document, unexpected mutation, wrong page, or callable PDF-only tool outside the reader fails the check. Missing identity, page or lifecycle evidence leaves it insufficient. All checks are deterministic.
