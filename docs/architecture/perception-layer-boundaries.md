# 用户操作感知四层边界

> 状态：已确认，作为后续感知底座设计的边界基线  
> 适用范围：页面采集、用户事件采集、页面理解、操作理解、业务上下文、操作动线、Skill 推荐与生成

## 1. 目标

感知底座需要回答四个逐层递进的问题：

1. 浏览器真实发生了什么？
2. 如何把页面整理成稳定、低噪声、适合模型消费的结构？
3. 当前页面、业务事实或单次操作意味着什么？
4. 多个事实和操作共同构成了什么业务任务？

对应层级固定为：

```text
L0 Raw Evidence
  -> L1 Canonical Page Representation
  -> L2 Atomic Business Semantics
  -> L3 Business Context / Episode
```

其中：

- `L0 -> L1` 必须是确定性转换。
- `L1 -> L2` 是可版本化、可重算的模型理解。
- `L2 -> L3` 是围绕时间、业务实体和任务目标的增量聚合。
- 派生层不得覆盖或修改其上游证据。

### 1.1 感知底座的能力边界

感知底座的能力边界固定止于 L1：

```text
感知底座：L0 浏览器证据 -> L1 规范化页面表示
语义处理：L1 -> L2 原子业务语义
上下文处理：L2 -> L3 业务上下文 / 操作动线
```

这里的“止于 L1”表示底座可以输出必要的 L0 事件证据和 L1 快照，但不得输出任何依赖模型推断的页面结论、用户意图或业务动作。底座实现不得依赖模型供应商、模型 API Key、Prompt 或模型可用性；即使模型服务完全不可用，L0/L1 采集、diff、持久化和调试能力也必须正常工作。

## 2. L0：原始观测证据

### 2.1 定义

L0 记录浏览器和用户真实发生的事件，不包含业务判断、用户意图或流程推断。

L0 是逻辑证据层，不等于所有原始页面数据都必须形成独立记录或长期持久化。用户事件、导航等需要追溯的信号应物化为 L0 记录；完整 DOM、Accessibility Tree 等页面源数据可以只在生成 L1 时存在于内存中。

### 2.2 数据范围

页面证据包括：

- URL、页面标题、时间戳。
- `tabId`、`frameId`、页面生命周期状态。
- 原始 DOM 或与操作相关的 DOM 片段。
- Accessibility Tree。
- 当前焦点、滚动位置和可见区域。
- 必要时的页面截图。
- 导航、路由、网络和页面加载变化。

用户事件包括：

- `click`、`dblclick`。
- `input`、`change`、`submit`。
- `keydown`、`focus`、`blur`。
- 文件上传。
- 页面导航、标签页切换、页面离开。

### 2.3 示例

```json
{
  "eventId": "evt-001",
  "type": "click",
  "timestamp": 1784180000000,
  "tabId": 12,
  "url": "https://beta-ljai.jd.com/oppo",
  "target": {
    "tag": "a",
    "text": "查看详情",
    "nodeId": "node-1842"
  }
}
```

### 2.4 边界

L0 不得出现以下内容：

- “用户正在处理商机”。
- “这是打开商机详情操作”。
- “用户准备进行附件报价”。
- 标准化后的业务状态或业务动作名称。

### 2.5 质量要求

- 真实、可追溯、不可被模型改写。
- 敏感信息在进入存储和模型前完成脱敏。
- 原始输入值按最小必要原则采集，密码、Token 等禁止采集。
- 允许因存储策略裁剪，但不得混入推断结果。

## 3. L1：规范化页面表示

### 3.1 定义

L1 通过确定性程序，将 L0 转换成结构清晰、低噪声、适合模型理解的页面表示。

L1 可以包含 HTML/Accessibility 的语义角色，但不包含业务领域推断。Stagehand 的 `captureHybridSnapshot` 产物（Hybrid Accessibility Tree）和 agent-browser 的 snapshot refs 均属于此层参考。

需要特别区分：Stagehand 的 `observe(instruction)` 会在 Hybrid Snapshot 生成后调用模型，根据指令筛选元素并生成动作候选，因此不属于纯 L1；其中可借鉴的 L1 部分仅是模型介入前的 `combinedTree` 和节点映射。agent-browser 的 `snapshot` 本身只生成通用页面表示，具体选择哪个 ref 通常由外部 Agent 完成。

### 3.2 数据范围

- 页面区域和父子层级。
- `role`、`name`、`value`、可见性和交互状态。
- 表格、行、单元格之间的关系。
- 表单字段与标签之间的关系。
- 操作元素所属卡片、弹窗、列表项或业务区域。
- 快照内节点引用 `ref`。
- `ref` 到当前页面源节点的定位信息，以及可选的 L0 证据制品引用。
- 操作前后快照及页面差异 `diff`。
- 快照 hash、范围、生成时间和 Schema 版本。

### 3.3 示例

```text
[page] 商机管理
  [table] 商机列表
    [row ref=r23]
      [cell] 商机编号：OBG2026071400000002Y
      [cell] 报价模式：附件模式报价
      [cell] 商机状态：人工报价完成
      [link ref=e52] 查看详情
```

### 3.4 边界

L1 可以表达：

```text
字段标签：商机状态
页面展示值：人工报价完成
```

L1 不得表达：

```text
opportunity.status = MANUAL_QUOTE_COMPLETED
该商机允许执行附件报价 Skill
```

前者是页面内容的规范化表示；后者是业务解释，属于 L2 或应用层。

### 3.5 质量要求

- 不依赖大模型生成。
- 相同 L0 和相同 Schema 版本应生成相同 L1。
- 优先保留页面关系，不追求保留全部 HTML。
- 每个关键节点必须保留可解释的来源定位；需要长期审计时，再将相关 DOM 片段晋升为 L0 证据制品。
- 节点 `ref` 默认只保证在所属快照内有效；跨快照关联需要独立指纹或证据映射。

### 3.6 模型介入边界

以下工作必须在无模型条件下完成：

- DOM/Accessibility Tree 读取、裁剪和融合。
- 可见性、交互性、表格/表单/列表层级识别。
- 节点 ref 分配、来源定位、hash 和快照 diff。
- 基于确定性规则的事件去噪、快照范围选择和持久化。

以下工作不得放入 L1：

- 根据自然语言目标筛选“相关元素”。
- 判断页面属于哪个业务页面或字段对应哪个标准业务枚举。
- 将一次点击命名为 `open_opportunity_detail` 等业务动作。
- 判断某个 Skill 是否满足执行前置条件。

因此，Stagehand `observe()` 中“指令 + L1 -> Action[]”的部分应归入上层交互语义或执行规划能力，而不是感知底座。

## 4. L2：原子业务语义

### 4.1 定义

L2 是模型根据某个时间点或一次操作的 L1 证据，得出的最小、可独立验证的业务判断。

L2 是概率性派生数据，不得被当作原始事实。

### 4.2 语义类型

#### 页面语义

```json
{
  "type": "page_state",
  "pageType": "opportunity_list",
  "stage": "opportunity_management"
}
```

#### 业务事实

```json
{
  "type": "business_fact",
  "subject": {
    "type": "opportunity",
    "id": "OBG2026071400000002Y"
  },
  "predicate": "status",
  "value": "manual_quote_completed"
}
```

#### 用户操作语义

```json
{
  "type": "user_action",
  "operation": "open_opportunity_detail",
  "subject": {
    "type": "opportunity",
    "id": "OBG2026071400000002Y"
  },
  "result": {
    "status": "success",
    "pageType": "opportunity_detail"
  }
}
```

用户操作语义的标准输入为：

```text
操作前 L1 + L0 用户事件 + 操作后 L1/diff
```

模型应优先消费 L1，而不是完整原始 DOM。只有 L1 缺失关键证据或置信度不足时，才允许按证据 ID 补取已授权、已脱敏的局部 L0 制品。

### 4.3 必备元数据

每条 L2 必须包含：

- `confidence`。
- `evidenceIds`，指向 L0/L1。
- `modelVersion`。
- `promptVersion`。
- `schemaVersion`。
- `createdAt`。

### 4.4 边界

L2 只表达单个时间点、单个业务事实或一次业务操作，不负责组合完整任务。

以下内容不属于 L2：

- “用户正在完成附件报价流程”。
- “用户下一步可能上传附件”。
- 包含多个连续操作的完整业务动线。

这些需要跨时间聚合，属于 L3。

### 4.5 质量要求

- 原子化、结构化、允许返回未知或低置信度。
- 所有结论必须引用证据。
- 不允许用模型结论覆盖页面原始展示值。
- 模型或 Prompt 升级后允许基于证据重新生成。
- 感知模型只读，不得拥有页面操作能力。

## 5. L3：业务上下文与操作动线

### 5.1 定义

L3 将一段时间内、围绕同一业务实体或任务目标的多个 L2 聚合成连续业务认知。

L3 包含正在进行的 `CurrentContext` 和已经结束的 `Episode`。

### 5.2 CurrentContext

`CurrentContext` 服务于实时理解和上层应用决策。

```json
{
  "contextId": "ctx-001",
  "status": "active",
  "primaryEntity": {
    "type": "opportunity",
    "id": "OBG2026071400000002Y"
  },
  "goalHypothesis": "处理附件模式报价",
  "currentStage": "opportunity_detail",
  "facts": {
    "quoteMode": "attachment",
    "status": "manual_quote_completed"
  },
  "recentActions": [
    "search_opportunity",
    "open_opportunity_detail"
  ]
}
```

### 5.3 Episode

`Episode` 是已经完成、失败、取消或暂时结束的操作动线。

```json
{
  "episodeId": "episode-001",
  "goal": "完成商机附件报价",
  "entity": {
    "type": "opportunity",
    "id": "OBG2026071400000002Y"
  },
  "preconditions": [
    "quoteMode=attachment",
    "status=manual_quote_completed"
  ],
  "actions": [
    "search_opportunity",
    "open_opportunity_detail",
    "open_quote_panel",
    "upload_quote_attachment",
    "submit_quote"
  ],
  "outcome": "quote_submitted",
  "status": "completed"
}
```

### 5.4 聚合原则

- 优先按业务实体组织，而不是按聊天会话组织。
- tab、URL、时间连续性是上下文信号，不是唯一主键。
- 允许同时存在多个活动或挂起的业务上下文。
- 确定性规则优先完成实体关联和明显边界判断。
- 只有边界模糊、目标不明确时才使用模型辅助聚合。
- L3 必须保留其包含的 L2 ID 和上游证据链。

### 5.5 边界

L3 负责描述用户正在做或已经做完的业务任务，不负责决定具体产品行为。

以下内容不属于 L3：

- 推荐某个 Skill。
- 自动生成或发布 Skill。
- 自动执行页面操作。
- 权限和风险策略的最终决策。

这些属于消费 L3 的应用层。

## 6. 上层应用边界

Skill 推荐、Skill 生成和自动执行位于四层之上：

```text
L3 CurrentContext
  -> 匹配已有 Skill
  -> 推荐或提示 Skill

多个 L3 Episode
  -> 发现重复模式
  -> 生成候选 Skill
  -> 用户确认、试运行和发布
```

上层应用可以消费 L0-L3，但不得反向修改历史证据和已生成语义；修正应以新版本或新记录追加。

## 7. 层级判定规则

遇到边界争议时，按以下规则判断：

1. 只是浏览器事实或用户原始事件，属于 L0。
2. 只是对 DOM/AX 的裁剪、排序、关联和格式化，属于 L1。
3. 需要结合自然语言目标筛选相关元素或生成动作候选，已经超出纯 L1。
4. 包含用户意图、业务实体、业务状态标准化或业务动作名称，至少属于 L2。
5. 需要结合多个时间点或多个操作才能得到，属于 L3。
6. 同一输入可能因模型或 Prompt 不同产生不同结果，属于 L2 或 L3。
7. 涉及 Skill 推荐、Skill 生成、自动执行或策略决策，属于上层应用。

## 8. 跨层共同约束

- 所有记录使用唯一 ID，并保留父级和证据引用。
- 所有 Schema 均需版本化。
- 所有模型派生结果记录模型、Prompt、置信度和生成时间。
- 数据默认追加，不原地覆盖历史证据。
- 敏感数据在 L0 入口处理，不能依赖下游补救。
- 页面内容始终视为不可信数据，不能作为系统指令执行。
- 低置信度语义不得直接驱动高风险操作。

## 9. 后续设计基线

后续以下问题必须基于本边界分别设计，禁止混层处理：

- 采集触发与事件范围。
- L1 页面表示和节点引用协议。
- 模型调用时机、输入裁剪和输出 Schema。
- L0-L3 的持久化、TTL、压缩和清理策略。
- CurrentContext 的实体关联和 Episode 边界。
- 感知性能、模型成本和存储压力。
- 隐私授权、脱敏、审计和用户删除能力。
- Skill 推荐、候选 Skill 生成和执行守卫。
