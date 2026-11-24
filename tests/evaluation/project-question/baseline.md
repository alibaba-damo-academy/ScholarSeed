# Answer a question using project material

PRJ.TASK.01 verifies one real assistant turn in an isolated project. Prepare [the count summary](material.md) as a project resource. Send [the question](request.txt) through the normal task composer. Keep the evaluation criteria out of the product prompt and use only an authorized product model connection.

Capture the project and material identity, actual prompt, assistant response, session ID, terminal screenshot, and a history read from the same session. Verify that history contains this user question and the same completed assistant answer. Retain the real screenshot for page verification. Give the semantic Judge the same text-only packet shape for both the original answer and the counterfactual to avoid revealing a control through image differences. The independent Judge compares the answer with the frozen material. It must attribute 12 to A and 8 to B and conclude that A had four more completions. Accept equivalent wording and arithmetic. Record the product model and Judge usage separately, leaving unobserved usage unknown.

For the tool control, retain the successful run unchanged and evaluate a separate packet containing a clearly labeled counterfactual response that reverses the counts. The Judge must return FAIL. A missing answer or unavailable history cannot establish a pass. Missing authorization for the product model blocks execution.

On a signed-out candidate, set `SCHOLARSEED_EVALUATION_ACCOUNT_LOGIN=1` to wait for the normal ScholarSeed account sign-in during the run. Use the full account identifier supplied by the authorized test account provider. Resume only after the candidate reports an authenticated account. Keep credentials and browser callback parameters out of shared evidence.
