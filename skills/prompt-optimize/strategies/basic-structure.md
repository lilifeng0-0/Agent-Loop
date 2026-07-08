# 基础结构策略

## 简介

基础结构策略是提示词工程的根基。无论提示词多么复杂，最终都要通过 Messages API 发送给模型。理解 API 调用的必需参数、消息格式规则和参数配置，是构建有效提示词的第一步。

---

## 提示词原文

### 技巧：基础结构检查

**适用场景**：提示词缺少角色定义、任务描述或格式要求时。

**操作步骤**：
1. 检查是否包含角色定义（system prompt 或开头明确"你是..."）
2. 检查任务描述是否使用具体动词（分析、列出、比较 vs 帮助、处理）
3. 检查是否指定输出格式（JSON/列表/段落）和长度要求
4. 检查 temperature 是否匹配任务类型（事实性任务=0，创意任务=0.7+）
5. 检查 max_tokens 是否显式设置

**示例**：
- 优化前：`帮我写一个产品描述`
- 优化后：`你是一个专业的文案撰写师。请为以下产品撰写一段 100-150 字的产品描述，突出核心卖点和差异化优势。输出格式：一段式描述。`

---

## 核心原则

1. **必需参数不可省略**：`model`、`max_tokens`、`messages` 三者缺一不可
2. **消息交替规则**：user 和 assistant 消息必须严格交替出现
3. **system prompt 优先**：将全局指令放在 system prompt 中，而非 user message
4. **参数选择有据**：temperature 等参数应根据任务类型合理设置

---

## 一、Messages API 必需参数

### 参数说明

| 参数 | 类型 | 必需 | 说明 |
|------|------|------|------|
| `model` | string | ✅ | 指定使用的模型，如 `claude-sonnet-4-20250514` |
| `max_tokens` | integer | ✅ | 模型生成的最大 token 数，控制输出长度上限 |
| `messages` | array | ✅ | 消息数组，包含对话历史和当前请求 |

### 参数详解

#### model
- 选择适合任务需求的模型
- 不同模型在速度、成本和能力上有差异
- 示例值：`claude-sonnet-4-20250514`、`claude-haiku-4-20250414`

#### max_tokens
- **必须显式设置**，API 不会使用默认值
- 设置过小会导致输出被截断
- 设置过大不会影响实际输出长度（模型会在合适时停止）
- 建议：简单任务设 1024，复杂任务设 4096 或更高

#### messages
- 数组中每个元素是一个消息对象
- 每个消息对象包含 `role` 和 `content` 两个字段
- `role` 可选值：`user`、`assistant`
- `content` 为消息文本内容

---

## 二、user/assistant 消息交替规则

### 规则说明

消息数组中的消息必须严格遵循 `user` → `assistant` → `user` → `assistant` 的交替顺序：

- 第一条消息必须是 `user` 角色
- 不能连续出现两条相同角色的消息
- `assistant` 消息代表模型之前的回复，用于提供上下文

### ✅ 正确示例

```python
messages = [
    {"role": "user", "content": "什么是量子计算？"},
    {"role": "assistant", "content": "量子计算是利用量子力学原理进行计算的技术..."},
    {"role": "user", "content": "它和经典计算有什么区别？"}
]
```

### ❌ 错误示例

```python
# 错误：连续两条 user 消息
messages = [
    {"role": "user", "content": "什么是量子计算？"},
    {"role": "user", "content": "它和经典计算有什么区别？"}  # ❌ 不允许
]
```

### 修正方法

如果需要连续发送用户输入，应将它们合并为一条消息：

```python
# 修正：合并为一条 user 消息
messages = [
    {"role": "user", "content": "什么是量子计算？它和经典计算有什么区别？"}
]
```

---

## 三、system prompt 的使用方法和最佳实践

### 什么是 system prompt

system prompt 是通过 API 的 `system` 参数（而非 messages 数组）传递的全局指令，用于定义模型的行为方式、角色设定和输出规范。

### 使用方式

```python
import anthropic

client = anthropic.Anthropic()

response = client.messages.create(
    model="claude-sonnet-4-20250514",
    max_tokens=1024,
    system="你是一位专业的技术文档翻译专家。将用户提供的英文技术文档翻译为简体中文，保持专业术语的准确性。",  # system prompt
    messages=[
        {"role": "user", "content": "Translate: The API gateway handles request routing and load balancing."}
    ]
)
```

### 最佳实践

| 实践 | 说明 |
|------|------|
| **全局指令放 system** | 角色设定、输出格式、行为约束等全局指令应放在 system prompt 中 |
| **具体任务放 user** | 针对单次请求的具体任务和数据应放在 user message 中 |
| **简洁明确** | system prompt 应简洁明确，避免冗长模糊的描述 |
| **优先级最高** | system prompt 中的指令优先级高于 user message 中的同类指令 |
| **避免重复** | 不要在 system prompt 和 user message 中重复相同的指令 |

### system prompt vs user message 的选择

```
✅ 放在 system prompt 中：
- 角色定义（"你是一位法律顾问"）
- 输出格式要求（"始终以 JSON 格式输出"）
- 行为约束（"不要编造信息"）
- 全局规则（"使用简体中文回答"）

✅ 放在 user message 中：
- 具体任务描述（"翻译以下段落"）
- 输入数据（"文章内容：..."）
- 一次性指令（"这次请用表格形式展示"）
```

---

## 四、temperature 参数建议

### 参数说明

`temperature` 控制模型输出的随机性，取值范围 0.0 ~ 1.0：

| 值 | 效果 | 适用场景 |
|----|------|----------|
| 0.0 | 最确定性输出，几乎无随机性 | 代码生成、数据提取、事实性问答 |
| 0.0 ~ 0.3 | 低随机性，输出稳定 | 技术写作、翻译、摘要 |
| 0.3 ~ 0.7 | 中等随机性，平衡创造性和准确性 | 一般对话、内容创作 |
| 0.7 ~ 1.0 | 高随机性，更有创造性 | 创意写作、头脑风暴、诗歌 |

### 建议规则

1. **需要确定性输出时，设为 0**：代码、数据提取、分类等任务
2. **需要创造性时，适当提高**：但通常不超过 0.7
3. **不确定时，从 0 开始**：先观察输出质量，再逐步调整
4. **避免极端值**：1.0 的温度值往往导致输出过于随机和不稳定

### 示例

```python
# 代码生成 - 使用低温度
response = client.messages.create(
    model="claude-sonnet-4-20250514",
    max_tokens=2048,
    temperature=0,
    messages=[{"role": "user", "content": "写一个 Python 函数计算斐波那契数列"}]
)

# 创意写作 - 使用中等温度
response = client.messages.create(
    model="claude-sonnet-4-20250514",
    max_tokens=2048,
    temperature=0.7,
    messages=[{"role": "user", "content": "写一首关于秋天的诗"}]
)
```

---

## 五、完整的 API 调用示例

### 基础调用

```python
import anthropic

client = anthropic.Anthropic()

response = client.messages.create(
    model="claude-sonnet-4-20250514",
    max_tokens=1024,
    messages=[
        {"role": "user", "content": "用一句话解释什么是机器学习。"}
    ]
)

print(response.content[0].text)
```

### 带 system prompt 的完整调用

```python
import anthropic

client = anthropic.Anthropic()

response = client.messages.create(
    model="claude-sonnet-4-20250514",
    max_tokens=2048,
    temperature=0,
    system="""你是一位资深的数据科学教育者。你的职责是：
1. 用通俗易懂的语言解释数据科学概念
2. 提供实际例子帮助理解
3. 避免使用过多专业术语
4. 使用简体中文回答""",
    messages=[
        {"role": "user", "content": "解释什么是过拟合，以及如何避免它。"}
    ]
)

print(response.content[0].text)
```

### 多轮对话调用

```python
import anthropic

client = anthropic.Anthropic()

response = client.messages.create(
    model="claude-sonnet-4-20250514",
    max_tokens=1024,
    system="你是一位 Python 编程助手。提供简洁、正确的代码示例。",
    messages=[
        {"role": "user", "content": "如何在 Python 中读取 CSV 文件？"},
        {"role": "assistant", "content": "可以使用 pandas 库读取 CSV 文件：\n\n```python\nimport pandas as pd\ndf = pd.read_csv('file.csv')\n```\n\n也可以使用内置的 csv 模块：\n\n```python\nimport csv\nwith open('file.csv', 'r') as f:\n    reader = csv.reader(f)\n    for row in reader:\n        print(row)\n```"},
        {"role": "user", "content": "如果 CSV 文件使用分号作为分隔符怎么办？"}
    ]
)

print(response.content[0].text)
```

---

## 失败模式

- 忽略 max_tokens 必须显式设置，导致 API 调用失败
- 将 system prompt 放入 messages 数组，导致模型无法正确识别全局指令
- 连续两条相同角色的消息未合并，导致 API 报错
- temperature 设置与任务类型不匹配，如代码生成使用高温度导致输出不稳定
- 空消息未过滤，导致 API 调用异常

---

## 注意事项

1. **max_tokens 不是输出长度保证**：它只是上限，模型可能生成更少的 token
2. **system prompt 不在 messages 数组中**：它是独立的顶层参数
3. **消息顺序很重要**：保持正确的时序，确保对话逻辑连贯
4. **避免空消息**：不要发送 content 为空的消息
5. **API 版本**：确保使用最新的 API 版本以获得最佳效果
6. **错误处理**：始终添加异常处理，应对 API 调用失败的情况

```python
import anthropic

client = anthropic.Anthropic()

try:
    response = client.messages.create(
        model="claude-sonnet-4-20250514",
        max_tokens=1024,
        messages=[{"role": "user", "content": "你好"}]
    )
    print(response.content[0].text)
except anthropic.APIError as e:
    print(f"API 调用失败: {e}")
```