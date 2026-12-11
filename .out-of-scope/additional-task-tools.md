# Additional Task Lifecycle Tools

Slim's current optional controls are `task_status`, `task_cancel`,
`task_reply` and child `task_report`. OpenCode owns execution, same-session
follow-ups, completion delivery and recovery. Use native `subagent(sessionID,
prompt)` to continue a child; `task_revive`, `task_message`, `task_result` and
`wait_for_user` are no longer registered.

The historical rejection below is evidence against adding duplicate steering
or recovery tools, not a description of today's task surface. Each retained
control remains independently selectable through `disabled_tools`, and
`backgroundJobs.mode: "off"` omits all four without disabling native delegation.

## Why this is out of scope

On PR #1078 ("feat(tools): add task_steer for steering stuck running
background tasks"), alvinunreal declined the new tool:

> Don't think we need another task tool

and stated the supported approach (on #1061 and #1078):

> I'd make orchestrator prompt tune to never delegate foreground and if stuck
> task_revive should be used.

An additional tool must demonstrate a host gap, rather than another path for
native continuation, steering or recovery. Tool definitions consume model
context even before use. The job board referenced in the old discussions was
removed with the managed lifecycle; it is not a current authority.

## Prior requests

- PR #1078 — "feat(tools): add task_steer for steering stuck running
  background tasks" (closed)
- #1061 — stuck-task / foreground-delegation thread carrying the same
  recommendation