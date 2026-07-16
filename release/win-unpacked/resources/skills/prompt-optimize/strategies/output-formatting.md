# 输出格式策略

## 简介

输出格式策略关注如何让模型按照你期望的格式输出结果。通过明确指定输出格式、使用预填充技术和停止序列，你可以精确控制输出的结构和内容，使结果更易于程序化处理。

---

## 提示词原文

### 技巧：输出格式控制

**适用场景**：提示词未指定输出格式、长度或结构，或输出不符合预期格式时。

**操作步骤**：
1. 指定输出格式：JSON、XML、Markdown 表格、编号列表、自由文本
2. 对于 JSON 输出，提供 schema 示例：`{"name": "string", "age": "number"}`
3. 指定长度约束：字数、条目数、段落数
4. 考虑使用预填充（在 assistant 消息中预写开头）强制格式
5. 配置停止序列防止输出溢出

**示例**：
- 优化前：`列出所有可能的解决方案`
- 优化后：`列出 3-5 个解决方案，每个方案包含：方案名称（10字以内）、优点（20字以内）、缺点（20字以内）。输出为 JSON 数组格式。`

---

## 核心原则

1. **明确指定格式**：不要让模型猜测你想要的输出格式
2. **XML/JSON 是结构化输出的首选**：便于程序解析和处理
3. **预填充技术引导输出**：通过 assistant 消息预先填充开头，引导模型按指定格式输出
4. **停止序列控制边界**：使用停止序列精确控制输出的结束位置

---

## 一、XML 标签格式化输出

### 为什么使用 XML 格式化输出

XML 标签格式化输出的优势：
- **结构清晰**：每个字段有明确的标签标识
- **易于解析**：可用正则表达式或 XML 解析器提取
- **自描述性**：标签名称本身就是字段说明
- **容错性好**：即使格式有小瑕疵，也容易修复

### 基础 XML 输出模板

在提示词中指定输出格式：

```
请分析以下文本的情感，按以下 XML 格式输出：

<sentiment>
[正面/负面/中性]
</sentiment>

<confidence>
[0-100 的数字]
</confidence>

<key_phrases>
[列出 3 个关键短语]
</key_phrases>
```

### Before/After 示例

**Before**（无格式指定）：
```
分析这段话的情感。
```

**输出**：
> 这段话表达了积极的情感，说话者对未来充满期待和信心...

**After**（XML 格式指定）：
```
分析这段话的情感。按以下格式输出：

<sentiment>[正面/负面/中性]</sentiment>
<confidence>[0-100]</confidence>
<explanation>[一句话解释]</explanation>
```

**输出**：
```xml
<sentiment>正面</sentiment>
<confidence>85</confidence>
<explanation>文本中包含"期待"、"信心"等积极词汇，整体语气乐观。</explanation>
```

---

## 二、JSON 格式化输出

### JSON 输出模板

```
请提取以下文本中的人物信息，以 JSON 格式输出。格式如下：

{
  "name": "人物姓名",
  "age": 年龄数字,
  "occupation": "职业",
  "location": "所在地"
}

只输出 JSON，不要添加其他文字。
```

### JSON 输出示例

**提示词**：
```
从以下文本中提取人物信息，以 JSON 格式输出：

<text>
张伟今年 35 岁，是一名软件工程师，目前在北京工作。
</text>

输出格式：
{
  "name": "姓名",
  "age": 数字,
  "occupation": "职业",
  "location": "城市"
}
```

**输出**：
```json
{
  "name": "张伟",
  "age": 35,
  "occupation": "软件工程师",
  "location": "北京"
}
```

### JSON 输出注意事项

1. **要求"只输出 JSON"**：避免模型在 JSON 前后添加解释文字
2. **提供完整的格式示例**：包含字段名和示例值
3. **处理转义字符**：JSON 中的引号、换行等需要正确转义
4. **验证输出**：程序化使用时，始终验证 JSON 的有效性

---

## 三、预填充（Prefill）技术的 4 种用途

预填充是指在 messages 数组中添加一条 `assistant` 消息，预先填充输出的开头部分。这可以引导模型从特定格式或内容开始输出。

### 用途 1：强制 JSON 输出

**问题**：即使要求 JSON 输出，模型有时仍会在 JSON 前添加文字。

**解决方案**：预填充 `{` 让模型直接从 JSON 开始。

```python
response = client.messages.create(
    model="claude-sonnet-4-20250514",
    max_tokens=1024,
    messages=[
        {"role": "user", "content": "提取以下人物信息，以 JSON 格式输出：\n姓名：李明，年龄：28，职业：设计师"},
        {"role": "assistant", "content": "{"}  # 预填充
    ]
)
```

**输出**：
```json
  "name": "李明",
  "age": 28,
  "occupation": "设计师"
}
```

### 用途 2：跳过前言

**问题**：模型有时会在回答前添加"好的，让我来..."之类的前言。

**解决方案**：预填充输出的第一部分，跳过前言。

```python
response = client.messages.create(
    model="claude-sonnet-4-20250514",
    max_tokens=1024,
    messages=[
        {"role": "user", "content": "列出 5 种编程语言的名称和用途"},
        {"role": "assistant", "content": "1."}  # 预填充编号开头
    ]
)
```

**输出**：
```
 Python - 通用编程，数据科学和 Web 开发
2. JavaScript - Web 前端和后端开发
3. Java - 企业级应用和 Android 开发
4. C++ - 系统编程和游戏开发
5. Rust - 系统编程，注重安全和性能
```

### 用途 3：控制角色/风格

**问题**：需要模型以特定风格回答，但模型可能偏离。

**解决方案**：预填充风格化的开头。

```python
response = client.messages.create(
    model="claude-sonnet-4-20250514",
    max_tokens=1024,
    system="你是一位海盗船长。",
    messages=[
        {"role": "user", "content": "今天天气怎么样？"},
        {"role": "assistant", "content": "啊哈！"}  # 预填充海盗风格开头
    ]
)
```

**输出**：
```
 今天的海风可真不错，适合出海！阳光照在海面上闪闪发光，
就像我金币堆里的宝藏一样耀眼。是时候扬帆起航了，水手们！
```

### 用途 4：引导特定格式

**问题**：需要模型以特定格式（如 XML）开始输出。

**解决方案**：预填充 XML 开头标签。

```python
response = client.messages.create(
    model="claude-sonnet-4-20250514",
    max_tokens=1024,
    messages=[
        {"role": "user", "content": "分析以下评论的情感：\n这个产品太棒了，强烈推荐！"},
        {"role": "assistant", "content": "<analysis>\n<sentiment>"}  # 预填充 XML 标签
    ]
)
```

**输出**：
```
正面</sentiment>
<confidence>95</confidence>
<reason>评论中包含"太棒了"和"强烈推荐"等强烈的积极表达。</reason>
</analysis>
```

---

## 四、多变量输出格式模板

当输出包含多个字段时，使用结构化模板确保完整性：

```
请分析以下文本，按以下格式输出：

<analysis>
<summary>
[50 字以内的摘要]
</summary>

<sentiment>
[正面/负面/中性]
</sentiment>

<key_entities>
<entity name="[实体名]" type="[人名/地名/组织/其他]">[简短描述]</entity>
<entity name="[实体名]" type="[人名/地名/组织/其他]">[简短描述]</entity>
</key_entities>

<topics>
[主题1], [主题2], [主题3]
</topics>
</analysis>
```

---

## 五、停止序列技巧

### 什么是停止序列

停止序列（stop sequences）是一组字符串，当模型生成的内容中出现这些字符串时，生成会立即停止。停止序列本身不会出现在输出中。

### 使用场景

1. **控制输出长度**：在列表输出中，防止模型生成过多项
2. **分隔多个输出**：在批量处理中，用停止序列分隔不同结果
3. **防止模型继续生成**：当模型完成预期输出后，防止它添加额外的解释

### 示例：控制列表输出

```python
response = client.messages.create(
    model="claude-sonnet-4-20250514",
    max_tokens=1024,
    stop_sequences=["\n\n"],  # 遇到空行就停止
    messages=[
        {"role": "user", "content": "列出 3 个 Python 的优点"}
    ]
)
```

### 示例：防止额外输出

```python
response = client.messages.create(
    model="claude-sonnet-4-20250514",
    max_tokens=1024,
    stop_sequences=["</output>"],  # 输出结束标签后停止
    messages=[
        {"role": "user", "content": """将以下内容翻译为英文，放在 <output> 标签中：

<text>
今天天气很好。
</text>"""},
        {"role": "assistant", "content": "<output>"}  # 预填充
    ]
)
```

**输出**：
```
The weather is very nice today.
```

> 注意：`</output>` 停止序列不会出现在输出中，但模型会在生成它之前停止。

### 停止序列最佳实践

| 实践 | 说明 |
|------|------|
| 选择不常见的序列 | 避免使用可能在正常输出中出现的字符串 |
| 结合预填充使用 | 预填充开始标签 + 停止序列结束标签 = 精确控制 |
| 测试验证 | 确保停止序列不会过早触发 |
| 多个停止序列 | 可以指定多个停止序列，任何一个匹配都会停止 |

---

## 六、Before/After 综合示例

### Before：无格式控制

**提示词**：
```
分析这篇文章的主题和情感。
```

**输出**：
> 这篇文章的主题是关于环境保护，作者表达了对当前环境状况的担忧。文章的总体情感是消极的，因为作者多次提到环境恶化的现状。不过文章最后也表达了一丝希望...

### After：完整格式控制

**提示词**：
```
分析以下文章的主题和情感，按指定格式输出。

<article>
随着全球气温持续上升，北极冰盖正以惊人的速度消融。科学家警告，
如果这一趋势得不到遏制，到 2050 年北极可能在夏季完全无冰。
然而，越来越多的国家开始重视这一问题，纷纷制定碳中和目标。
</article>

输出格式：
<result>
<topic>[主题，5字以内]</topic>
<sentiment>[正面/负面/中性/混合]</sentiment>
<confidence>[0-100]</confidence>
<key_evidence>[支撑判断的关键引用，1-2句]</key_evidence>
</result>
```

**输出**：
```xml
<result>
<topic>北极冰盖消融</topic>
<sentiment>混合</sentiment>
<confidence>80</confidence>
<key_evidence>"北极冰盖正以惊人的速度消融"（消极），"越来越多的国家开始重视"（积极）</key_evidence>
</result>
```

---

## 失败模式

- 仅说"以 JSON 格式输出"但未提供完整格式模板，导致字段名和结构不一致
- 未要求"只输出 JSON"，模型在 JSON 前后添加解释文字
- 停止序列选择不当，在正常输出中误触发导致输出截断
- 格式要求过于复杂（超过 5 层嵌套），模型输出不稳定
- 预填充内容与期望格式不匹配，反而引导模型偏离预期

---

## 注意事项

1. **格式指定要精确**：提供完整的格式示例，包括标签名、字段类型和示例值
2. **预填充不是必需的**：只有在模型经常偏离格式时才使用预填充
3. **停止序列与预填充配合**：两者结合使用效果最佳
4. **JSON 验证**：程序化使用 JSON 输出时，始终进行有效性验证
5. **格式复杂度适中**：过于复杂的格式要求可能导致模型输出不稳定
6. **测试边界情况**：当数据包含特殊字符（如 `<`、`{`）时，确保格式仍然正确