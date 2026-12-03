<a id="council-agent-guide"></a>

# 理事会智能体指南

当你希望获得不止一个模型的判断时，可以使用多模型共识。

<a id="table-of-contents"></a>

## 目录

- [概览](#overview)
- [快速设置](#quick-setup)
- [配置](#configuration)
- [模型回退链](#model-fallback-chain)
- [选择理事会模型与理事模型](#choosing-the-council-model-vs-councillor-models)
- [预设示例](#preset-examples)
- [角色提示词](#role-prompts)
- [使用方法](#usage)
- [兼容性说明](#compatibility-notes)
- [故障排查](#troubleshooting)

---

<a id="overview"></a>

## 概览

**理事会智能体**并行运行多位**理事**，再将它们的输出综合成一个回答。

<a id="what-you-get"></a>

### 你能获得什么

- 通过多个模型交叉核对，获得**更高的置信度**
- 来自不同提供商或模型系列的**多元视角**
- 只有部分理事返回时，仍能**平稳降级**
- 通过**可配置预设**，权衡不同的成本与速度

<a id="how-it-works"></a>

### 工作原理

预设中的每位理事都注册为名为 `councillor-<name>` 的动态子智能体
（例如 `councillor-alpha`、`councillor-beta`），各自使用单独配置的模型。
编排器通过宿主原生 `subagent()` 工具，在深度 1 并行派发所有理事，
每位理事都显示在独立的 TUI 窗格中。

席位会话只接收派发时提供的提示词，不接收父会话中的其他内容，因此编排器会在每个席位的
提示词中嵌入所需上下文的简要总结。理事拥有只读代码库工具（read/glob/grep 等）；
这一边界始终由权限配置强制执行，绝不依靠提示词文字。

所有理事都已回答后（或者编排器对无回应席位的有界等待超时后，参阅
[失败时的行为](#failure-behavior)），编排器调用理事会智能体，传入问题，
并在末尾添加一行 `Seats: <id, id>`，列出席位派发返回的会话 ID。
运行框架会在调用执行前解析这些 ID，并附上完整的已存储回答，因此编排器绝不会自行重新输入
席位文本。理事会智能体本身不等待任何人：它没有工具，直接根据上下文中已有的内容开始工作。

> 席位钩子从宿主读取每个子会话及其对话记录。它只附上能够归属于综合开始前该席位
> 最新提示词的回答（参阅[你会看到什么](#what-you-see)）。

<a id="who-dispatches-whom"></a>

### 谁负责派发谁

**编排器**派发所有理事席位和理事会综合器；理事会智能体本身不派发任何智能体
（它没有工具）：

```text
User / Orchestrator
        |
        +--> subagent(): councillor-alpha (configured model)   } dispatched
        +--> subagent(): councillor-beta  (configured model)   } in parallel
        +--> subagent(): councillor-gamma (configured model)   } by the orchestrator
        |
        v
subagent(agent='council', prompt=<question + 'Seats: <id, id>' line>)
        |
        v   harness resolves the returned IDs and attaches every seat response
Council agent (no tools) synthesizes the responses
        |
        v
Structured report: Council Response / Per-Councillor Details / Council Summary
```

<a id="why-councillors-stay-independent"></a>

### 为什么理事保持独立

理事绝不会看到彼此的回答。每个席位派发时只接收所需提示词，之后由理事会智能体综合全部结果。
这是有意的设计：理事会优于单个模型的原因，是不同模型上的席位会犯*不同的*错误，
而不是让它们争论。

实测中，使用相同模型的审查者在发现项层面的重叠率为 52–62%；不同模型之间则降至 37–46%。
三个席位的理事会，已经能形成有效的不同偏差审查者组合。
增加让席位 B 批评席位 A 的阶段，会牺牲这种独立性，换取一轮没有实测准确率提升依据的审查；
而且[一项重复审查研究](https://arxiv.org/abs/2603.16244)发现，随着误报增多，
精确率和 F1 的下降超过了召回率提升带来的收益。

组建阵容时，由此得到的实用结论是：**席位质量重于席位数量。** 测试中，最强与最弱审查模型的
差距，大于所有同模型配置之间的整体差距，最弱审查者的得分甚至低于基线自审。
故障转移到弱模型的席位会削弱理事会，而不是为其增益。

完整推理、证据和已排除的替代方案见：
[ADR-002：理事会席位保持独立](adr/002-council-seat-independence.md)。

---

<a id="quick-setup"></a>

## 快速设置

在插件配置中添加一个理事会模型和至少一个理事会预设：

`~/.config/opencode/oh-my-opencode-slim.json`

```jsonc
{
  "preset": "openai",
  "presets": {
    "openai": {
      "council": { "model": "openai/gpt-6" }
    }
  },
  "council": {
    "presets": {
      "default": {
        "alpha": { "model": "openai/gpt-6-luna" },
        "beta": { "model": "google/gemini-3-pro" },
        "gamma": { "model": "openai/gpt-5.3-codex" }
      }
    }
  }
}
```

然后在消息中请求使用它。理事会模式通过**关键词触发**：编排器的静态提示词只包含席位名单
（列出席位的 `## Council` 行），`council-inject` 钩子监测发给编排器的用户消息，
并在第一条含触发词的消息上，**仅一次**注入完整的理事会模式流程。
之后该区块保留在历史中，作为持续适用的流程；后续触发不会重复注入，因此每个会话只支付
一次词元成本，而非每次触发都支付。匹配前会剔除代码块和行内代码，斜杠命令始终不会触发：

- **英语**：`council` / `@council`、`councillor`、`consensus`、
  `second opinion`, `roundtable`, `multiple opinions`, `multiple models`,
  `several models`, `multi-model`, `multi-agent`, `panel`, `deliberate`,
  `deliberation`, `diverse perspectives`, `sounding board`
- **简体中文**：`议会`、`顾问团`、`圆桌`、`共识`、`第二意见`、`多方意见`、
  `多模型`, `多个模型`, `几个模型`, `别的模型`, `其他模型`, `多代理`, `多智能体`
- **日语**：`評議会`、`協議会`、`円卓`、`合意`、`セカンドオピニオン`、
  `複数のモデル`, `マルチエージェント`
- **韩语**：`평의회`、`위원회`、`원탁`、`합의`、`세컨드 오피니언`、
  `여러 모델`, `멀티에이전트`
- **波斯语**：`شورا`、`انجمن`、`میزگرد`、`اجماع`、`نظر دوم`、`چند مدل`、`چندعامله`

```text
Run a council: what is the safest migration strategy for this schema change?
```

---

<a id="configuration"></a>

## 配置

<a id="top-level-council-config"></a>

### 顶层理事会配置

```jsonc
{
  "council": {
    "default_preset": "default",

    "presets": {
      "default": {
        "alpha": { "model": "openai/gpt-6-luna" }
      }
    }
  }
}
```

| 设置 | 类型 | 默认值 | 说明 |
|---------|------|---------|-------------|
| `presets` | object | - | **必填。** 有名称的理事预设 |
| `default_preset` | string | `"default"` | 未指定预设时使用的预设 |

<a id="councillor-config"></a>

### 理事配置

预设中的每个条目代表一位理事：

| 字段 | 类型 | 必填 | 说明 |
|-------|------|----------|-------------|
| `model` | string \| array | 是 | `provider/model` 字符串，或按顺序尝试、直到某个模型响应的有序回退链 |
| `variant` | string | 否 | 可选的模型变体或推理设置（用于链中未自行指定该设置的条目） |
| `prompt` | string | 否 | 可选的角色指导，附加在理事的系统提示词末尾 |

<a id="council-agent-synthesizer-config"></a>

### 理事会智能体（综合器）配置

**综合器模型**的配置位置**不**在 `council.presets` 内。

请通过常规智能体配置体系设置：

```jsonc
{
  "presets": {
    "openai": {
      "council": { "model": "openai/gpt-6", "variant": "high" }
    }
  }
}
```

也可以使用全局覆盖：

```jsonc
{
  "agents": {
    "council": {
      "temperature": 0.2
    }
  }
}
```

---

<a id="model-fallback-chain"></a>

## 模型回退链

`model` 为字符串时，理事只使用该模型。

`model` 为数组时，理事按顺序遍历回退链：

```jsonc
{
  "council": {
    "presets": {
      "review": {
        "reviewer": {
          "model": [
            "openai/gpt-6",
            { "id": "google/gemini-3-pro", "variant": "high" },
            "anthropic/claude-opus-4-6"
          ],
          "prompt": "Focus on bugs, edge cases, and failure modes."
        }
      }
    }
  }
}
```

条目可以是 `provider/model` 字符串，或 `{ "id", "variant" }` 对象。
发生失败时，该理事按顺序尝试符合条件的条目。席位响应为空时，编排器会重试一次。

---

<a id="choosing-the-council-model-vs-councillor-models"></a>

## 选择理事会模型与理事模型

这里有两个模型层次：**理事会智能体**模型（`@council`，负责最终综合），以及并行展开的
**理事**模型。配置理事会智能体可改变综合器或理事会共享行为；配置理事可改变投票者、
模型多样性或角色行为。`agents.councillor` 可设置理事的共享选项（温度、提供商
`options`、MCP、技能、颜色），但**绝不能**设置理事模型或模型变体；它们来自
`council.presets.<preset>.<councillor>`（`model` 和 `variant`）。

---

<a id="preset-examples"></a>

## 预设示例

```jsonc
{
  "presets": {
    "openai": {
      "council": { "model": "openai/gpt-6" }
    }
  },
  "council": {
    "default_preset": "balanced",
    "presets": {
      "balanced": {
        "alpha": { "model": "openai/gpt-6-luna" },
        "beta": { "model": "google/gemini-3-pro" },
        "gamma": { "model": "anthropic/claude-opus-4-6" }
      }
    }
  }
}
```

单理事预设沿用相同结构，只包含一个条目。

---
<a id="role-prompts"></a>

## 角色提示词

每位理事都可以接收独立的引导提示词：

```jsonc
{
  "council": {
    "presets": {
      "review-board": {
        "reviewer": {
          "model": "openai/gpt-6-luna",
          "prompt": "Focus on bugs, edge cases, and failure modes."
        },
        "architect": {
          "model": "google/gemini-3-pro",
          "prompt": "Focus on maintainability, boundaries, and long-term design."
        },
        "optimizer": {
          "model": "openai/gpt-5.3-codex",
          "prompt": "Focus on performance, latency, and resource usage."
        }
      }
    }
  }
}
```

理事看到的角色提示词会附加在其**系统提示词**末尾，而不是用户提示词末尾：

```text
<councillor system prompt>

<role prompt>
```

---

<a id="usage"></a>

## 使用方法

<a id="invocation"></a>

### 调用

在消息中请求共识，参阅上面的[触发词列表](#quick-setup)；会话中的第一个触发词
会注入理事会模式流程（仅一次，后续触发不再重复注入），编排器会并行派发全部理事席位：

```text
Should we use a job queue or an outbox pattern here? Get a council's opinion.
```

编排器也可能针对影响重大或含糊的决策自行运行理事会。注入由关键词触发，每个会话只付一次
词元成本，因此从未请求理事会的会话不为该流程消耗任何词元。

**禁用注入。** 使用 `disabled_hooks: ["council-inject"]` 可完全关闭关键词注入
（参阅[钩子](configuration.md#hooks)）。理事会智能体和理事席位仍然可用，可以继续按名称派发，
但不会再自动注入流程。编排器提示词中的席位名单仍是唯一的静态成本；禁用该钩子后，
它会增加一行手动派发提示（`Seats: ... — dispatch via <tool>() when the
user asks for consensus.`），因为流程区块将永远不会出现。

**禁用理事会。** 将 `council` 列入 `disabled_agents` 会禁用整条链路
（理事会智能体、理事席位、席位指针、关键词注入）。完全没有理事会配置时，也不会构建该链路。

<a id="what-you-see"></a>

### 你会看到什么

每位理事都并行派发，并在运行时占用独立的 TUI 窗格；空闲时，各理事从 @ 提及菜单中隐藏
（仍可按名称派发）。OMO-Slim 侧边栏默认也隐藏 `council`、`councillor` 和所有
`councillor-<seat>` 行；设置 `sidebarShowHiddenAgents: true` 即可显示这些行。
随着理事完成工作，它们的回答会以流式方式写入窗格。所有理事回答或失败后，编排器会调用
理事会智能体，并传入包含派发所返回会话 ID 的 `Seats: <id, id>` 行，
运行框架将收集到的回答附在该调用中，由理事会智能体综合成报告。

解析器在 `native` 和 `off` 两种模式下都会读取宿主会话。只有属于发起调用的父会话的精确
`ses_` ID 才能解析。仍在处理最新提示词的席位会报告 `[no response — still running]`。
无法读取的会话，以及在综合开始时或之后才获准进入的提示词，会得到 `[no response — …]`
占位符，而不是历史文本。

<a id="output"></a>

### 输出

理事会回答包括：

1. **理事会回答** — 综合后的最终答案。
2. **各理事详情** — 使用精确席位名称，列出每个席位的关键见解或失败状态。
3. **理事会总结** — 一致意见、分歧及其解决方式、剩余不确定性、下一步行动，
   以及已回答席位之间的共识程度（`unanimous`、`majority` 或 `split`）。

<a id="failure-behavior"></a>

### 失败时的行为

| 场景 | 行为 |
|----------|----------|
| 部分理事失败 | 综合成功理事的回答；在报告中标记失败席位 |
| 全部理事失败 | 报告将所有席位列为失败；无法提供综合回答 |
| 席位响应为空 | 重试一次，若仍为空则标记为失败 |

---

<a id="compatibility-notes"></a>

## 兼容性说明

<a id="removed-master-fields"></a>

### 已移除的 `master` 字段

`council.master*` 键已移除：它们会被忽略并产生警告
（参阅[已退役的设置](configuration.md#invalid-or-retired-settings)）。

请改用：

```jsonc
{
  "presets": {
    "openai": {
      "council": { "model": "openai/gpt-6" }
    }
  }
}
```

<a id="reserved-keys-inside-presets"></a>

### 预设内的保留键

- 名为 `master` 的预设键已移除：该条目会被忽略并产生警告。
- 嵌套的旧版 `councillors` 对象已移除：包装层及其中的理事会被忽略并产生警告。
  请将理事直接放在预设下。

---

<a id="troubleshooting"></a>

## 故障排查

<a id="council-is-missing"></a>

### 缺少 `@council`

只有存在 `config.council` 时，理事会才可用。

请确保配置包含一个 `council` 区块，且至少有一个预设。

<a id="preset-not-found"></a>

### 找不到预设

请检查：

1. 预设名称是否正确
2. 预设是否存在于 `council.presets` 下
3. 运行时省略预设时，`default_preset` 是否指向真实存在的预设

<a id="all-councillors-fail"></a>

### 全部理事失败

请确认配置的模型 ID 存在于你的 OpenCode 环境中。每个理事模型都必须是
你的 OpenCode 环境能够访问的有效 `provider/model` 标识符。
