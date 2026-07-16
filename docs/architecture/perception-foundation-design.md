# 感知底座设计

> 状态：设计基线  
> 依赖：[用户操作感知四层边界](./perception-layer-boundaries.md)  
> 当前范围：L0 原始观测证据与 L1 规范化页面表示，不包含 L2 模型业务理解和 L3 上下文聚合

## 1. 设计结论

感知底座采用以下原则：

1. **事件驱动，不持续轮询页面。**
2. **只感知用户当前可见、已授权域名的活动标签页。**
3. **用户操作采用 Before + Event + After 两阶段证据。**
4. **底座输出 L0/L1 `ObservationBundle`，不输出业务结论。**
5. **L0/L1 分级持久化，完整 DOM 和截图默认不长期保存。**
6. **采集不阻塞用户操作，快照和持久化异步执行。**
7. **所有数据追加写入并保留证据链，派生结果不覆盖历史记录。**
8. **感知底座止于 L1，不调用大模型，也不依赖 Agent 是否在线。**

### 1.1 开源方案借鉴边界

本设计对 Stagehand 和 agent-browser 的借鉴范围固定为模型介入前的页面表示能力：

| 方案能力 | 本设计归属 | 是否借鉴到感知底座 |
|---|---|---|
| agent-browser `snapshot` / refs | L1 | 是 |
| Stagehand `captureHybridSnapshot` / `combinedTree` | L1 | 是 |
| Stagehand `observe(instruction)` 的模型筛选与 Action 生成 | L1 之上的交互语义/执行规划 | 否 |
| 外部 Agent 根据 snapshot 选择 ref | L1 消费方 | 否 |

两者虽然都以 DOM 和 Accessibility Tree 为页面来源，但职责不同：snapshot 解决“页面上有什么以及如何引用”，observe 进一步解决“针对某个目标应该操作什么”。感知底座只负责前者。

### 1.2 L0 的物化边界

L0 是逻辑证据层，不要求所有原始数据先落盘再生成 L1。实际实现将 L0 分为两类：

- **事件型 L0**：点击、提交、导航、页面生命周期等，需要形成独立记录并保留证据 ID。
- **页面源 L0**：实时 DOM、Accessibility Tree、样式和可见性等，默认只在内存中作为 L1 构建输入，不单独持久化完整副本。

因此页面变化后的标准链路是：

```text
轻量 L0 ChangeSignal
  -> 防抖并等待页面稳定
  -> 瞬时读取当前 DOM/Accessibility（页面源 L0）
  -> 在同一处理过程中直接生成 L1
  -> 选择性持久化 ChangeSignal、L1 关键帧或 diff
```

这是一条逻辑分层、物理合并的流水线：实现上可以在一个 snapshot 过程内完成 L0 页面源读取和 L1 转换，但输出 Schema 和证据边界仍保持分离。

### 1.3 页面变化时的实际产出

页面变化不等于立即生成并落盘一份完整 L0 DOM。标准流程是：

```text
DOM Mutation / 路由 / 用户事件
  -> 轻量 ChangeSignal
  -> 确定性去噪、防抖、稳定判断
  -> 瞬时读取 DOM/AX
  -> 直接生成候选 L1
  -> 与上一稳定 L1 做 hash/diff
  -> 无有效变化则丢弃，有效变化才发布 ObservationBundle
```

整个过程不调用模型。页面变化是否“有效”只依据可配置的确定性规则，例如可见文本、交互节点、控件状态和结构关系是否变化，不依据业务含义判断。

## 2. 启用范围

### 2.1 默认启用条件

只有同时满足以下条件时才进行页面内容感知：

- 用户已开启感知功能。
- 当前域名位于用户授权的域名列表。
- 当前页面为 `http` 或 `https` 页面。
- 标签页属于当前聚焦窗口且处于活动状态。
- 页面未被用户临时暂停记录。

### 2.2 非活动标签页

非活动标签页默认只记录生命周期元数据：

- 标签页创建、关闭。
- URL 变化。
- 标题变化。

不读取 DOM、不生成 L1 快照。标签页重新激活时生成一次页面检查点。

### 2.3 可见性与用户控制

产品必须提供：

- 明确的“正在感知”状态。
- 暂停/恢复入口。
- 域名级授权管理。
- 查看、导出和删除感知数据的入口。

## 3. 触发机制

触发分为硬触发、交互触发和软触发。

### 3.1 硬触发

硬触发总是发起候选检查点采集，但相同页面实例、相同 `contentHash` 的结果只更新时间元数据，不重复持久化快照：

| 触发 | 输出 |
|---|---|
| 标签页首次激活 | `page_enter` + 完整 L1 关键帧 |
| 页面首次加载完成 | 当前页面实例尚无关键帧时生成 `page_ready` + 完整 L1 关键帧 |
| 浏览器硬导航 | 新 `pageInstanceId` + 完整 L1 关键帧 |
| SPA 路由变化 | `route_change` + 新 L1 关键帧或 diff |
| 标签页重新激活 | `tab_resume` + 当前 L1 检查点 |
| 页面离开/关闭 | `page_exit`，结束当前页面实例 |
| 感知暂停/恢复 | `recording_paused` / `recording_resumed` |

### 3.2 用户交互触发

以下事件生成 L0，并按规则生成操作前后 L1：

| 事件 | 采集策略 |
|---|---|
| `click` / `dblclick` | 记录目标及其语义容器，生成 Before/Event/After |
| `submit` | 记录表单结构，等待结果区域或导航变化 |
| `change` | 记录字段标签、类型和脱敏后的最终值 |
| `input` | 不记录每次按键，仅作为 change/blur 的前置信号 |
| `keydown` | 只记录 Enter、Escape、Tab 等可能改变流程的按键 |
| 文件上传 | 记录文件数量和类型；文件内容与完整路径不采集 |
| `focus` / `blur` | 默认不单独生成检查点，除非引起有效页面变化 |
| 滚动 | 不记录滚轮事件；跨越显著页面区域或触发新内容时生成状态变化检查点 |

### 3.3 页面变化软触发

MutationObserver 只作为“页面可能变化”的提示，不直接持久化每条 Mutation。

仅当变化满足以下条件之一时才生成 L1 diff：

- 可见文本发生有效变化。
- 新增或移除可交互元素。
- `disabled`、`checked`、`selected`、`expanded` 等交互状态变化。
- 弹窗、抽屉、提示、结果区域出现或消失。
- 表格、列表、表单主体发生变化。
- 用户操作后出现新的可见反馈区域。

以下变化默认忽略：

- 动画、光标和 hover 样式。
- 仅影响展示的 class/style 变化。
- 时间计数器、轮播和广告刷新。
- 不可见区域的高频渲染。

### 3.4 页面稳定判断

After 快照不使用无限等待的 `networkidle`，采用 DOM 安静窗口：

- 默认连续 500ms 没有有效变化，认为页面稳定。
- 最长等待 3s；超时仍生成快照，但标记 `stable: false`。
- 发生硬导航时等待新文档可读取后重新计时。
- 新事件到达时，取消或合并尚未开始的低优先级快照任务。

以上数值是第一版默认值，后续允许通过策略配置和性能数据调整。

## 4. 一次用户操作的感知生命周期

```text
1. 捕获用户事件（capture phase）
2. 立即生成轻量 L0 Event，不遍历整页 DOM
3. 关联最近一次稳定 L1，作为 Before
4. 保存目标节点微快照，防止点击后节点消失
5. 等待导航或页面进入稳定窗口
6. 生成 After L1，优先采集目标相关区域
7. 计算 Before/After diff
8. 生成 ObservationBundle
9. 异步持久化并发布给下游 L2 消费者
```

如果操作后页面没有有效变化，仍返回事件证据，并设置：

```json
{
  "changeDetected": false,
  "afterSnapshot": null
}
```

## 5. 感知输出协议

感知底座的统一输出称为 `ObservationBundle`。

### 5.1 ObservationBundle

```ts
interface ObservationBundle {
  schemaVersion: string;
  observationId: string;
  kind: "page_checkpoint" | "interaction" | "state_change" | "lifecycle";
  trigger: TriggerDescriptor;
  observedAt: number;
  sessionId: string;
  tabId: number;
  origin: PageContextRef;
  result?: PageContextRef;
  previousObservationId?: string;
  event?: RawInteractionEvent;
  beforeSnapshot?: CanonicalPageSnapshot;
  afterSnapshot?: CanonicalPageSnapshot;
  diff?: PageSnapshotDiff;
  artifacts?: EvidenceArtifact[];
  changeDetected: boolean;
  quality: ObservationQuality;
  privacy: PrivacySummary;
}

interface PageContextRef {
  frameId: string;
  pageInstanceId: string;
  routeVersion: number;
  url: string;
}
```

普通页内变化只有 `origin`；发生硬导航或跨页面实例跳转时，`origin` 指向 Before 页面，`result` 指向 After 页面。每个 Snapshot 同时携带自身页面上下文，避免跨页面 Observation 产生归属歧义。

### 5.2 TriggerDescriptor

```ts
interface TriggerDescriptor {
  source: "page" | "user" | "dom" | "tab" | "recording";
  reason:
    | "page_enter"
    | "page_ready"
    | "navigation"
    | "route_change"
    | "tab_resume"
    | "click"
    | "dblclick"
    | "submit"
    | "change"
    | "key_action"
    | "upload"
    | "meaningful_dom_change"
    | "page_exit"
    | "recording_paused"
    | "recording_resumed";
}
```

### 5.3 RawInteractionEvent（L0）

```ts
interface RawInteractionEvent {
  eventId: string;
  type: "click" | "dblclick" | "submit" | "change" | "key_action" | "upload";
  capturedAt: number;
  targetSnapshotId?: string;
  targetRef?: string;
  targetFingerprint?: string;
  targetEvidence?: RawTargetEvidence;
  input?: RedactedInputEvidence;
}
```

`targetRef` 只在 `targetSnapshotId` 指向的快照内有效；`targetFingerprint` 用于跨快照候选关联，但不能作为强一致主键。

### 5.4 CanonicalPageSnapshot（L1）

```ts
interface CanonicalPageSnapshot {
  schemaVersion: string;
  snapshotId: string;
  capturedAt: number;
  context: PageContextRef;
  scope: "full_page" | "viewport" | "target_region";
  url: string;
  title: string;
  viewport: ViewportState;
  rootNodes: string[];
  nodes: Record<string, CanonicalNode>;
  focusedRef?: string;
  targetRef?: string;
  contentHash: string;
  stable: boolean;
  truncated: boolean;
}
```

### 5.5 CanonicalNode（L1）

```ts
interface CanonicalNode {
  ref: string;
  parentRef?: string;
  children: string[];
  role: string;
  name?: string;
  value?: string;
  description?: string;
  states: {
    visible: boolean;
    interactive: boolean;
    disabled?: boolean;
    checked?: boolean | "mixed";
    selected?: boolean;
    expanded?: boolean;
    required?: boolean;
  };
  relation?: {
    labelRef?: string;
    containerRef?: string;
    rowRef?: string;
    cellRefs?: string[];
  };
  source: SourceLocator;
  evidenceArtifactIds?: string[];
}

interface SourceLocator {
  frameId: string;
  backendNodeId?: string;
  axNodeId?: string;
  deterministicPath?: string;
}
```

`source` 用于页面实例存活期间回到真实节点，不能承诺跨导航有效。`evidenceArtifactIds` 仅在目标 DOM 片段被短期保存或晋升为审计证据时存在，避免为了满足引用关系而持久化整页原始 DOM。

### 5.6 PageSnapshotDiff（L1）

```ts
interface PageSnapshotDiff {
  beforeSnapshotId: string;
  afterSnapshotId: string;
  navigation?: {
    fromUrl: string;
    toUrl: string;
  };
  addedRefs: string[];
  removedRefs: string[];
  changed: Array<{
    beforeRef: string;
    afterRef?: string;
    fields: string[];
    matchMethod: "source_id" | "fingerprint" | "structure";
    matchScore: number;
  }>;
  affectedRegions: string[];
  changeHash: string;
}
```

跨快照不能直接复用 ref。diff 应先用同一页面实例内的 source ID 精确匹配，再依次使用稳定指纹和结构位置匹配；`matchScore` 是确定性算法分数，不是模型置信度。低匹配分数时应表达为删除和新增，不能强行关联。

### 5.7 输出边界

`ObservationBundle` 不得返回：

- 页面业务类型。
- 标准化业务实体。
- 用户操作名称，如 `open_opportunity_detail`。
- 用户目标和流程阶段。
- Skill 推荐与可执行判断。

这些属于 L2、L3 或上层应用。

同时，底座不得接受自然语言 instruction 作为快照生成条件。下游可以请求确定性的范围参数，例如 `targetRef`、`selector`、`viewport` 或节点上限，但不能要求底座“只返回与附件报价相关的元素”。

## 6. 快照范围策略

快照分三种范围：

### 6.1 full_page

用于：

- 页面首次进入。
- 硬导航和重要 SPA 路由变化。
- 标签页重新激活且当前快照不可复用。
- 下游明确要求补充完整页面证据。

### 6.2 target_region

用于大多数用户交互，包含：

- 操作目标节点。
- 最近的表格行、表单、卡片、弹窗或主要语义容器。
- 相关标签、字段和值。
- 可能承载操作反馈的邻近区域。

### 6.3 viewport

用于：

- 当前页面变化无法可靠归属到目标区域。
- 滚动加载或区域切换。
- 页面结构不完整时的补充快照。

优先级为：`target_region > viewport > full_page`。只有确有必要时才扩大范围。

### 6.4 跨页面操作的证据连续性

对于“列表点击详情后跳转”的操作，Before 与 After 可以属于不同页面实例：

```text
Before target_region：目标行、行内字段、被点击链接
Event：click + 目标微快照
After full_page/viewport：新 URL、标题、详情页主体
Diff：记录 navigation，不强行进行跨文档节点匹配
```

这样 L1 能完整保留“从哪一行进入了哪个详情页”的页面事实，但不会在底座中推断“满足 Skill 前置条件”；该判断由未来 L2 或上层守卫完成。

## 7. 持久化设计

持久化采用热数据、证据数据和晋升数据三层策略。

### 7.1 热数据

保存在内存或会话级存储：

- 当前标签页最近稳定 L1。
- 当前页面节点 ref 到 DOM 节点的映射。
- 尚未完成的 Before/Event/After 操作事务。
- 待持久化队列。

生命周期：页面实例结束、标签页关闭或浏览器会话结束后释放。

### 7.2 默认持久化矩阵

| 数据 | 默认策略 | 说明 |
|---|---|---|
| 页面和标签页生命周期事件 | 持久化 | 体积小，用于时间线 |
| 脱敏后的用户交互事件 | 持久化 | L0 核心证据 |
| 完整原始 DOM | 不持久化 | 仅生成 L1 时短暂使用 |
| 操作目标附近 DOM 片段 | 短期持久化 | 用于追溯和低置信度补充 |
| L1 完整页面关键帧 | 选择性持久化 | 页面进入、导航、重要检查点 |
| L1 target_region 快照 | 持久化 | 用户操作核心证据 |
| L1 diff | 持久化 | 体积较小，表达操作结果 |
| 页面截图 | 默认不持久化 | 仅显式授权或后续按需补充 |
| ref 到真实 DOM 对象映射 | 不持久化 | 只在页面实例内有效 |

### 7.3 证据晋升

新数据先进入短期证据缓冲区。出现以下情况时，将其晋升为长期证据：

- 被 L2 语义结果引用。
- 被 L3 Episode 引用。
- 用户标记为重要。
- 用于 Skill 候选生成或质量评测。

未被引用的高体积证据按 TTL 清理。这样既支持未来模型重算，也避免长期保存所有页面数据。

### 7.4 建议默认 TTL

| 数据 | 初始默认值 |
|---|---|
| 未引用目标 DOM 片段 | 24 小时 |
| 未引用 L1 target_region | 7 天 |
| 未引用完整 L1 关键帧 | 3 天 |
| 脱敏交互事件和 diff | 30 天 |
| 已晋升证据 | 跟随对应 L2/L3 生命周期 |

TTL 必须可配置，最终以公司安全和隐私规范为准。

### 7.5 存储介质

- IndexedDB：Observation 元数据、事件、L1 节点、diff 和索引。
- OPFS：后续确需保存的压缩大快照或截图等二进制制品。
- `chrome.storage.session`：少量跨 Side Panel 生命周期的活动标签页状态。
- `chrome.storage.local`：仅保存用户策略和授权配置，不保存大体积观测数据。

## 8. 隐私与脱敏

L0 入口必须完成脱敏，不能依赖 L1 或模型补救。

### 8.1 禁止采集

- 密码字段。
- Token、Cookie、Authorization Header。
- 信用卡安全码等明确敏感字段。
- 文件内容和本地完整路径。
- 用户未授权域名的页面内容。

### 8.2 默认脱敏

- 邮箱、手机号、身份证等按策略掩码。
- 普通输入框优先保存字段标签、类型、长度和是否发生变化。
- 只有业务确需且策略允许时保存明文值。
- 截图需要独立开关，并支持区域遮罩。

### 8.3 页面不可信

页面文本和 DOM 内容始终标记为不可信数据。感知底座只生成 L0/L1，不执行页面中出现的任何指令。

## 9. 性能预算

第一版按以下目标设计：

- 用户事件捕获处理不超过 10ms，不在事件回调中遍历整页 DOM。
- 同一标签页同时最多执行一个 L1 快照任务。
- 有效 DOM 变化防抖窗口默认 300ms。
- After 稳定等待默认 500ms，最长 3s。
- 相同内容 hash 不重复持久化。
- 大页面优先 target_region，完整快照设置节点数和字符数上限。
- 写入采用批量异步提交，用户操作主线程不等待 IndexedDB。
- 感知队列拥塞时优先保留导航、提交和点击，丢弃可恢复的低价值变化。

需要观测的指标：

- 事件捕获耗时。
- L1 生成耗时。
- 页面主线程长任务增量。
- 快照节点数、字符数和压缩后大小。
- 快照去重率。
- 每分钟 Observation 数量。
- 队列积压和丢弃数量。
- 每域名、每用户存储增长速度。

## 10. 异常与降级

| 异常 | 降级策略 |
|---|---|
| 页面持续变化 | 超时输出 `stable: false` |
| 页面过大 | 截断并优先保留目标区域与交互节点 |
| 找不到目标节点 | 保存事件和目标微快照，不生成错误关联 |
| Before 快照缺失 | 生成 Event + After，并标记证据不完整 |
| After 快照失败 | 保留 Event + Before，允许后续补采 |
| IndexedDB 写入失败 | 保留内存队列并上报存储告警 |
| 存储达到配额 | 按价值顺序清理截图、完整快照、未引用片段 |
| 权限撤回 | 立即停止采集并清空活动页面映射 |

## 11. 下游消费方式

感知底座通过事件流发布 `ObservationBundle`：

```text
Perception Foundation
  -> Observation Repository
  -> L2 Semantic Processor
  -> Debug / Timeline UI
  -> Quality Evaluation
```

下游消费者只能读取或追加派生记录，不得修改 Observation 原始证据。

L2 处理器的推荐触发输入：

- `page_checkpoint`：理解页面类型和页面业务事实。
- `interaction`：理解单次用户操作及结果。
- `state_change`：判断是否出现新的业务状态。
- `lifecycle`：通常不单独调用模型，只用于时间线和边界辅助。

以上仅定义未来消费接口，不属于感知底座第一阶段实现。感知底座不会主动调用 L2，也不会因 L2/Agent 不可用而停止采集。

## 12. 第一阶段验收范围

第一阶段只实现并验证：

1. 授权域名内活动标签页的生命周期感知。
2. click、change、submit 和导航四类核心事件。
3. 页面进入完整 L1 关键帧。
4. 用户操作 Before/Event/After 和 L1 diff。
5. ObservationBundle 的持久化和实时调试展示。
6. 暂停、恢复、域名授权和数据清理。

暂不包含：

- L2 模型业务理解。
- L3 CurrentContext/Episode。
- Skill 推荐与生成。
- 自动执行页面操作。
- 默认截图和完整网络响应采集。

### 12.1 第一阶段硬性验收约束

- 未配置任何模型 API Key 时，全部验收项仍可运行。
- 相同页面源、相同事件序列和相同 Schema 版本应生成一致的 L1。
- 页面高频无意义 Mutation 不产生持久化 Observation。
- 调试时间线只能展示页面事实和原始事件，不出现业务意图或 Skill 判断。

## 13. 待后续确认的问题

- 第一阶段是否只支持主 frame，还是同时覆盖 iframe。
- 普通输入框明文值的域名级采集策略。
- 默认 TTL 和最大存储额度。
- L1 节点数量、字符数和单次快照大小上限。
- 页面截图的触发与用户授权机制。
- 对 Canvas、虚拟列表和 Shadow DOM 的第一阶段支持范围。

## 14. 参考实现

- [agent-browser Snapshot and Refs](https://github.com/vercel-labs/agent-browser/blob/main/skill-data/core/references/snapshot-refs.md)：参考紧凑页面树、快照内 refs、页面变化后 ref 失效和区域快照。
- [agent-browser native snapshot](https://github.com/vercel-labs/agent-browser/blob/main/cli/src/native/snapshot.rs)：参考 DOM/Accessibility 到紧凑快照的确定性转换。
- [Stagehand hybrid snapshot capture](https://github.com/browserbase/stagehand/blob/main/packages/core/lib/v3/understudy/a11y/snapshot/capture.ts)：参考 DOM 与 Accessibility Tree 的融合及节点映射。
- [Stagehand observe handler](https://github.com/browserbase/stagehand/blob/main/packages/core/lib/v3/handlers/observeHandler.ts)：用于明确模型在 L1 生成后介入；其 Action 生成不属于感知底座。
