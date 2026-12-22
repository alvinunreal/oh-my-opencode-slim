# Optional OpenCode Tools

OpenCode owns these tools; Slim's `disabled_tools` does not control them.
The names and switches below were verified on OpenCode **2.6.0**.

| Tool | What it does | Disable in `opencode.jsonc` |
|---|---|---|
| `generate_image` | Creates or edits images with a generation model | Add `"-opencode.tool.image-generate"` to `plugins` |
| `generate_video` | Creates video with a generation model | Add `"-opencode.tool.video-generate"` to `plugins` |
| `automation_*` | Creates, updates, lists, pauses, resumes, and deletes scheduled or event-triggered work | Set `"automations": false` |

An available tool can take up model context without being called. OpenCode
sends direct tool definitions or advertises tools in its Code Mode catalog.
Media generation needs an available model of the corresponding type. The
automation tools can appear even with no schedules. Code Mode may give a
summary and let the model look up full signatures on demand, so removing a
tool does not save a fixed number of tokens.

To opt out of all three, merge these keys into the host config, keeping
existing entries in `plugins`:

```jsonc
{
  "plugins": [
    "-opencode.tool.image-generate",
    "-opencode.tool.video-generate"
  ],
  "automations": false
}
```

Reload OpenCode after editing. This leaves native `read`, `subagent`, Observer
and Council available. Image generation is separate from reading images and
from Slim's attachment relay. Disabling automations removes their tools and
`/automation` and prevents their actions in disabled projects; it does not
delete saved automations or disable native subagent Jobs.
