# Kairos • Python Call Memory

Opt in to a local evidence CodeLens for a Python file. This extension starts only the trusted Node.js and Python executables that you select. It uses a local SQLite file in VS Code workspace storage and never sends data on focus, uploads source, installs dependencies, or edits files automatically. The optional model command asks for permission every time.

1. Open one trusted local folder. Use **Kairos: Enable in This Workspace**. Select an installed Node.js 22.16+ (22.x) or 24+ build with SQLite FTS5, and Python 3.10 or later. Do not choose files from a checkout. Optional user settings are `kairos.nodePath` and `kairos.pythonPath`.
2. In your saved consumer file select a single call such as `quota(values, limit=take)`. Run **Kairos: Remember Selected Python Call**. Supply a short unique name and the target URI, for example `symbol:policy.py#quota` relative to the open folder. The source must be saved. Positional and keyword values must be distinct simple variables, not literals or expressions.
3. Reopen that workspace or switch back to the consumer file. The first line shows the verified example or a current signature for review. Click the lens or use **Kairos: Review Active Evidence** to recheck. The status bar remains available with CodeLens turned off. A change in the consumer's simple function header requests the signature alongside eligible evidence. The placeholder name `api` stands for the supplied callable.
4. Review behavior, flags and defaults independently. Changes to explicit argument binding block the old example. A missing or ambiguous source yields no example. To intentionally replace a record, retire it, re-read the code, and register the new example explicitly. **Kairos: Disable in This Workspace** stops delivery and the helper processes. Retirement hides an example; audit and database history can retain it.

After opt-in, the user setting `kairos.automaticDelivery` defaults to true. Set it to false for on-demand access only. Review Active Evidence and explicit draft requests still recheck disk. A stale, unsaved or replaced consumer cannot inherit a pending action. A physical replacement can require retirement and re-enrollment even when its bytes are identical.

## Optional role protection (0.2.3)

Use **Kairos: Remember a Guarded Python Call** on a saved, selected call to opt in for that file. Ordinary registrations keep their existing behavior. If the declaration cannot be uniquely resolved or the example cannot bind, you can separately authorize future current-declaration checks for that exact consumer, key, and source. Declining leaves the file unregistered. This limited grant stores no example. It can be retired with the same command as a normal registration.

Select one call or the three dots in a direct Python return statement. Run **Kairos: Preview a Local Python Call**, supply the inputs and confirm whether their roles continue. A guarded file waits for this information before publishing a lens. Choose the current declaration when the request has changed, even if the same local names happen to appear.

- A visible, eligible example can be shown alone when the saved simple function header and complete set of variable names match and the old call still binds. A changed default or direct deprecation warning requests fresh evidence instead.
- A different task or a change in explicit argument binding gets the verified current signature without an example. An unavailable, retired, disabled or detached binding cannot silently switch to current-only access.
- On a continued task, both reuse and new proposals must send each local variable to its prior formal destination. Equivalent keyword order is fine. Swapped destinations need manual review. The extension never corrects the mapping, applies a proposal without approval, or saves the file.

For a trusted partner extension, call the following with the active editor and selection still in place. A supplied variable list must contain one to 64 distinct simple names. An explicit adaptation always suppresses the prior.

~~~js
const packet = await api.guardedContext(key, variables, 'auto')
if (!packet) return
// Present only this packet. Obtain a proposal and explicit approval separately.
const result = await api.validateGuardedCall(packet, proposedCall)
if (!result.ok) return
~~~

Use the exact packet object returned by the API, not a serialized copy. The optional intent is auto, repeat or adapt. When automatic delivery is enabled the extension publishes this same packet once with the lens. The validation result carries a fixed reason on refusal. ROLE_CONFLICT means the call is syntactically allowed and binds, but would change a protected mapping. Stop for review. Other refusals indicate invalid input, an unbindable call or a changed context. Recheck immediately before any edit, including after waiting for approval. The legacy validateCall API checks binding only. Neither validation method writes a file.

Protection covers explicit argument destinations only. It cannot verify business intent, a previously incorrect mapping, or behavior inside the callable. A matching header is a conservative heuristic. Keep all user approval and source freshness checks in the consuming workflow.

## Optional local drafting

In **map** mode, one supplied variable and exactly one required parameter on a non-variadic declaration determine the only supported assignment. In this case you can review a fully local draft without a model. The same live checks and explicit replacement confirmation still apply. Other draft requests use the selected local model.

On a saved, registered file, select a simple call or the three dots in `return ...`. Choose **Kairos: Preview a Local Python Call**, describe the task and list the variables available at the call site. **Map** assigns each variable to a current formal parameter. **Call** writes a constrained expression. An ellipsis becomes a call to a variable named `api`; selecting a simple existing call preserves its callee. The dialog shows exactly the proposed input context before a request. Review the draft before replacing the selection. The command leaves the buffer unsaved and never runs the code.

An isolated local Python process checks the full selection against the saved editor buffer, including its exact AST location. Use a standalone name matching the registered function, a constructor, or an explicit `api` alias. Attribute access, comments, unrelated calls and strings are rejected. Proposed calls are checked against the current declaration before preview and again after approval. This does not detect two valid parameters with the wrong meaning.

Model-assisted drafting requires an already running local-only Ollama service, port 11434 by default, with one of the two verified Qwen builds (qwen2.5-coder:7b or qwen3:4b-instruct-2507-q8_0). Set OLLAMA_NO_CLOUD=1 in your service environment. No model downloads, cloud models or alternative network endpoints are supported. Only an explicitly approved request can use the local model. Without a supported model the evidence viewer still works.

Drafts subscribe to invalidation until completion. Disabling, retiring a record or observing a context change cancels pending requests. The extension checks context after listing the local models and before sending the draft input. Cancellation cannot recall bytes already sent. Review and decline the preview if the task or intent has changed.

## Boundaries

The first release supports one named registration per saved Python consumer file. A marker such as `# kairos: quota` only proposes a name during enrollment. It does not grant access. The API is local to a trusted extension host. A partner can subscribe to `onDidDeliver` or call `contextForActiveEditor()` immediately before an action to get a fresh decision. Do not interpret a previously delivered packet as ongoing permission. A registered source is checked on disk and should not be edited while an external client is acting.

Use only non-sensitive examples in trusted projects. Static call shape does not certify library behavior. Do not store secrets or rely on the extension to detect every side effect or editor buffer alias.
