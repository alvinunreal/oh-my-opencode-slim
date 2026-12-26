# src/agents/

## Responsibility

Defines agent personalities (Orchestrator, Explorer, etc.) and manages their configuration lifecycle. This directory implements the **Agent Factory Pattern**, where each agent is a specialized sub-agent with distinct capabilities, permissions, and routing rules. The Orchestrator agent (src/agents/index.ts) coordinates task delegation to these specialists. Note: Council and Councillor agents are included for multi-model consensus, with Councillors created dynamically per preset.

## Design

### Agent Types and Factories

Each agent is a **prompt-driven specialist** with a factory function that creates an `AgentDefinition`:

| Agent | Factory | Role | Permissions | Model Default |
|-------|---------|------|-------------|---------------|
| **orchestrator** | `createOrchestratorAgent()` | Workflow manager that delegates tasks to specialists | Primary agent with available guarded controls | Resolved from config or runtime preset |
| **explorer** | `createExplorerAgent()` | Fast codebase search, pattern matching, and external docs/library/web research | Read-only defaults; tool descriptions own mechanics | DEFAULT_MODELS.explorer |
| **oracle** | `createOracleAgent()` | Strategic technical advisor and code reviewer | Read-only defaults | DEFAULT_MODELS.oracle |
| **designer** | `createDesignerAgent()` | UI/UX design, review, and implementation | Read/write defaults | DEFAULT_MODELS.designer |
| **fixer** | `createFixerAgent()` | Fast implementation specialist for bounded tasks | Read/write defaults | DEFAULT_MODELS.fixer |
| **observer** | `createObserverAgent()` | Visual analysis specialist (images, PDFs, diagrams) | Strict read-only defaults (no edit/write/shell/execute); requires a vision-capable model | DEFAULT_MODELS.observer |
| **council** | `createCouncilAgent()` | Multi-model consensus synthesis with repository inspection | Read-only inspection tools; no writes, shell or delegation | DEFAULT_MODELS.council |
| **councillor** | Created dynamically by `buildCouncillorAgents()` | Read-only council advisor; registered per preset seat as `councillor-<name>` | Read-only defaults | Inherited from council preset |

### Configuration System

- **Default prompts**: Role/workflow guidance without duplicating tool catalogs or call syntax; tool descriptions own usage
- **User overrides**: From `~/.config/opencode/oh-my-opencode-slim.json` via `loadAgentPrompt()`
- **Agent colors**: Optional per-agent hex or theme-color overrides; no defaults (colorless agents get the host TUI's distinct palette colors)
- **Permission wildcards**: Applied via `applyDefaultPermissions()` in `index.ts`
- **Model resolution**: Supports string models, explicit `inheritModelFrom` policies, and priority-ordered arrays (`_modelArray`) for runtime fallback
- **Skill permissions**: Role default Skill grants from `getSkillPermissionsForAgent()`, registered before native `agents.<id>.permissions` rules
- **Council synthesis**: Uses `createReadOnlyAgentPermission()` to allow evidence inspection while denying writes, shell, Code Mode and delegation

### Pass-local Resolution

SDK and registry projections derive merged agent overrides/model arrays once
per pass. MCP projection uses that pass's configured namespace inventory and
the built-in role defaults; native `agents.<id>.permissions` rules refine them
at evaluation time. Marketplace
activation and agent construction arrive through
`marketplace.implementation`, loaded by the asynchronous composition root only
after its existing enabled gate; the registry remains synchronous. Permission
policies and host precedence do not change. Shared capabilities/ID schemas do
not load the full manifest graph.

### Agent Lifecycle

1. **Agent creation**: `createAgents(config)` instantiates all agents with merged configuration
2. **Dynamic councillors**: `buildCouncillorAgents()` (`council-agents.ts`) creates one `councillor-<name>` subagent per council preset seat, attaching `_modelArray` fallback chains for multi-model councillors
3. **Permission application**: `applyDefaultPermissions()` emits generated `allow` grants only for tools this generation registers, while preserving generated denies (the v2 base allows unmatched names). `question`, task tools, and interview submission stay primary-scoped by default — a parked child question has no headless answerer (explicit per-agent config wins). `task_report` is available to subagents by default except for agents whose factory map already denies `'*'` (Observer and councillors); its runtime still requires a host-confirmed parent session. Marketplace/ACP/AST grants follow their registration gates, and `disabled_tools: ["acp_run"]` also removes the wrappers that could call it. It then merges role default Skill grants before native `agents.<id>.permissions` rules, preserving rule order
4. **Task-rejection instruction**: `appendTaskRejectionInstruction()` appends the "outside your role" instruction to specialist prompts (`task-rejection.ts`)
5. **Display name injection**: Orchestrator prompt rewrites `@agent` mentions to user-configured display names
6. **Configuration export**: `getAgentConfigs()` converts `AgentDefinition` to OpenCode SDK format with classification metadata

## Flow

### Agent Instantiation Sequence (src/agents/index.ts)

```typescript
// 1. Gather sub-agent definitions with custom prompts
const protoSubAgents = Object.entries(SUBAGENT_FACTORIES)
  .filter(([name]) => !disabled.has(name))
  .map(([name, factory]) => {
    const customPrompts = loadAgentPrompt(name, config?.preset);
    return factory(getModelForAgent(name), customPrompts.prompt, customPrompts.appendPrompt);
  });

// 2. Apply overrides and default permissions
const builtInSubAgents = protoSubAgents.map((agent) => {
  const override = getOverrideFromAgents(config, agent.name);
  if (override) applyOverrides(agent, override);
  applyDefaultPermissions(agent, registeredTools);
  return agent;
});

// 3. Create Orchestrator (with its own overrides and custom prompts)
const orchestrator = createOrchestratorAgent(
  orchestratorModel
  orchestratorPrompts.prompt
  orchestratorPrompts.appendPrompt
);
applyDefaultPermissions(orchestrator, registeredTools, true);

// 4. Collect display names and inject into orchestrator prompt
const displayNameMap = new Map<string, string>();
// ... populate from orchestrator and all subagents ...
injectDisplayNames(orchestrator, displayNameMap);

// 5. Return agents array [orchestrator, ...allSubAgents]. Council seat names
//    are provided by the keyword-triggered hook, not the registered prompt.
return [orchestrator, ...allSubAgents];
```

### Council Synthesis Flow

The council agent is a read-only synthesis specialist:
- Receives seat replies automatically assembled by Slim from the
  Orchestrator's `Seats:` session IDs
- Can inspect repository evidence with read/glob/grep/LSP/list/search tools
- Cannot write, edit, run shell commands, execute Code Mode, ask questions, or
  dispatch another agent by default
- Defaults to Council Response, Per-Councillor Details, and Council Summary.
  Replacing the prompt replaces those sections; the Slim registry retains only
  the host checkpoint exception.

### Model Resolution and Fallback

- **Priority arrays**: When `model` is configured as an array in user config, it's stored as `_modelArray`
- **Explicit inheritance**: `inheritModelFrom: "session"` and `"orchestrator"` leave the agent model unset so OpenCode follows the live parent/orchestrator model, including later runtime fallback switches
- **Runtime fallback**: ForegroundFallbackManager resolves models at runtime when API errors occur; independent specialist chains follow a real parent fallback through v2's per-call model/variant override.
- **Preset overrides**: Runtime presets can override model/variant/temperature per agent

## Integration

### Consumed by src/index.ts

The main plugin entry point (`src/index.ts`) consumes the agent system:

```typescript
import { createAgents, getAgentConfigs } from './agents';

// During plugin initialization:
const agentDefs = createAgents(config);
const agents = getAgentConfigs(config);

// Register with OpenCode SDK
return {
  name: 'oh-my-opencode-slim',
  agent: agents, // SDK agent configs
  tool: tools,  // Tools including council tools
  mcp: mcps,    // MCP servers
  config: async (opencodeConfig) => { /* merge agent configs */ },
  event: async (input) => { /* session tracking, TUI state */ },
};
```

### Key Integration Points

1. **Agent selection**: OpenCode selects the orchestrator as the primary agent
2. **Task delegation**: Orchestrator delegates to specialists via the v2 host's `subagent` tool and its `agent` parameter
3. **Session tracking**: `sessionAgentMap` tracks which agent owns each session for TUI prompts
4. **Model resolution**: ForegroundFallbackManager handles runtime model switching for rate limits
5. **Permission system**: Role default and per-agent `skills*`/`mcps` selectors are registered before native `agents.<id>.permissions` rules; MCP access uses `<mcp>_*` actions on configured servers. Removed global `disabled_skills`/`disabled_mcps` leave native `skill.use`/`mcp.use` policies as the global controls; a removed per-agent `permission` field refuses startup. Ordinary agents get no child replay or session writes; Marketplace manifest ceilings still apply (with explicit owner `skills*`/`mcps` opt-in grants bounded by core-tool ceilings)

### Delegation Guidance

`role-descriptions.ts` supplies the built-in `description` strings. OpenCode
renders them in the `subagent` tool's permission-filtered roster. The
Orchestrator prompt holds coordination policy and user-supplied guidance, not
a stock specialist directory. It still lists exact hidden Council seat IDs.

## File Structure

- `index.ts` - Main agent factory and configuration system
- `orchestrator.ts` - Orchestrator agent definition and prompt builder
- `explorer.ts` - Fast codebase search, external docs, and library research specialist
- `oracle.ts` - Architecture and code review specialist
- `designer.ts` - UI/UX design specialist
- `fixer.ts` - Implementation execution specialist
- `observer.ts` - Visual analysis specialist
- `council.ts` - Multi-model consensus synthesis agent with read-only inspection
- `councillor.ts` - Read-only council advisor (internal)
- `council-agents.ts` - Dynamic `councillor-<name>` agent builders from council presets
- `task-rejection.ts` - Task-rejection instruction appended to specialist prompts
- `permissions.ts` - Permission factory for read-only agents

## Design Patterns

- **Factory Pattern**: Each agent has a factory function that creates its `AgentDefinition`
- **Strategy Pattern**: Different agents implement different strategies for different tasks
- **Decorator Pattern**: Configuration decorators (overrides, permissions, display names) wrap agent definitions
- **Observer Pattern**: Session tracking via `sessionAgentMap` and event handlers
- **Chain of Responsibility**: Task delegation flows from orchestrator to specialists
