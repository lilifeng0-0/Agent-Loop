"""
deep_research.py — 深度研究工作流脚本

移植自 MiMo Code 原生 deep-research.js，使用 agent_lib.py 提供的
agent() / parallel() / phase() / log() 函数编排工作流。

工作流步骤：
  1. Plan  — 分解问题为多条搜索线
  2. Search — 并行搜索各条线
  3. Extract — 去重 URL，读取源码，提取事实
  4. Group — 合并相同事实
  5. Crosscheck — 对抗性陪审团验证每个事实
  6. Report — 生成最终报告

用法：
  workflow_cli.py run deep_research --args '"你的研究问题"'
"""

from __future__ import annotations

import agent_lib
from typing import Any, Dict, List, Optional

# ---------------------------------------------------------------------------
# meta — 工作流元信息
# ---------------------------------------------------------------------------

meta: Dict[str, Any] = {
    "name": "deep-research",
    "description": (
        "深度研究编排器 — 并行搜索多个来源，读取最强来源，"
        "用对抗性陪审团交叉验证每个事实，并生成带引用的报告。"
    ),
    "whenToUse": (
        "当用户需要详尽、多来源、经过事实核查的回答而非快速回复时使用。"
        "如果请求过于宽泛或模糊（缺少预算、地区、用例、时间范围等），"
        "先提出一两个缩小范围的问题，然后将答案合并到传入的问题中。"
    ),
    "phases": [
        {"title": "Plan", "detail": "将问题（来自 args）分解为多条互补的搜索线"},
        {"title": "Search", "detail": "每条搜索线一个 web-search agent，并行执行"},
        {"title": "Extract", "detail": "去重 URL，读取顶级来源，提取可核查的事实"},
        {"title": "Group", "detail": "将断言相同内容的事实合并，确保每条只核查一次"},
        {"title": "Crosscheck", "detail": "对抗性陪审团验证每条事实 — 多数反对票将否决该事实"},
        {"title": "Report", "detail": "按确定性排序存活事实，合并并引用"},
    ],
}

# ---------------------------------------------------------------------------
# 可调参数
# ---------------------------------------------------------------------------

JURY_SIZE: int = 3         # 每条事实的陪审员数量
REJECT_QUORUM: int = 2     # 否决一条事实所需的反对票数，同时也是保留所需的最低有效票数
SOURCE_BUDGET: int = 15    # 实际读取的 URL 数量上限
FACT_CAP: int = 25         # 进入交叉验证的事实数量上限

# ---------------------------------------------------------------------------
# JSON Schema 常量（与原生 JS 版本一致）
# ---------------------------------------------------------------------------

PLAN_SHAPE: Dict[str, Any] = {
    "type": "object",
    "required": ["question", "lines"],
    "properties": {
        "question": {"type": "string"},
        "strategy": {"type": "string"},
        "lines": {
            "type": "array",
            "minItems": 3,
            "maxItems": 6,
            "items": {
                "type": "object",
                "required": ["topic", "query"],
                "properties": {
                    "topic": {"type": "string"},
                    "query": {"type": "string"},
                    "why": {"type": "string"},
                },
            },
        },
    },
}

HITS_SHAPE: Dict[str, Any] = {
    "type": "object",
    "required": ["hits"],
    "properties": {
        "hits": {
            "type": "array",
            "maxItems": 6,
            "items": {
                "type": "object",
                "required": ["url", "title", "fit"],
                "properties": {
                    "url": {"type": "string"},
                    "title": {"type": "string"},
                    "note": {"type": "string"},
                    "fit": {"enum": ["high", "medium", "low"]},
                },
            },
        },
    },
}

READ_SHAPE: Dict[str, Any] = {
    "type": "object",
    "required": ["facts", "tier"],
    "properties": {
        "tier": {"enum": ["primary", "secondary", "blog", "forum", "weak"]},
        "published": {"type": "string"},
        "facts": {
            "type": "array",
            "maxItems": 5,
            "items": {
                "type": "object",
                "required": ["statement", "excerpt", "weight"],
                "properties": {
                    "statement": {"type": "string"},
                    "excerpt": {"type": "string"},
                    "weight": {"enum": ["key", "support", "aside"]},
                },
            },
        },
    },
}

RULING_SHAPE: Dict[str, Any] = {
    "type": "object",
    "required": ["reject", "reason", "certainty"],
    "properties": {
        "reject": {"type": "boolean"},
        "reason": {"type": "string"},
        "certainty": {"enum": ["high", "medium", "low"]},
        "counter": {"type": "string"},
    },
}

GROUP_SHAPE: Dict[str, Any] = {
    "type": "object",
    "required": ["groups"],
    "properties": {
        "groups": {
            "type": "array",
            "items": {
                "type": "object",
                "required": ["canonical", "members"],
                "properties": {
                    "canonical": {"type": "string"},
                    "members": {"type": "array", "items": {"type": "number"}},
                    "urls": {"type": "array", "items": {"type": "string"}},
                },
            },
        },
    },
}

REPORT_SHAPE: Dict[str, Any] = {
    "type": "object",
    "required": ["answer", "findings", "limits"],
    "properties": {
        "answer": {"type": "string"},
        "findings": {
            "type": "array",
            "items": {
                "type": "object",
                "required": ["point", "certainty", "sources", "basis"],
                "properties": {
                    "point": {"type": "string"},
                    "certainty": {"enum": ["high", "medium", "low"]},
                    "sources": {"type": "array", "items": {"type": "string"}},
                    "basis": {"type": "string"},
                    "tally": {"type": "string"},
                },
            },
        },
        "limits": {"type": "string"},
        "followups": {"type": "array", "items": {"type": "string"}},
    },
}

# ---------------------------------------------------------------------------
# 辅助函数
# ---------------------------------------------------------------------------

def _canon_url(url: str) -> str:
    """将 URL 规范化：去掉 www 前缀和尾部斜杠，统一小写。"""
    try:
        from urllib.parse import urlparse
        parsed = urlparse(url)
        host = parsed.hostname or ""
        host = host.replace("www.", "", 1) if host.startswith("www.") else host
        path = parsed.path.rstrip("/")
        return (host + path).lower()
    except Exception:
        return url.lower()


# 排序用权重映射
_FIT_RANK = {"high": 0, "medium": 1, "low": 2}
_WEIGHT_RANK = {"key": 0, "support": 1, "aside": 2}
_TIER_RANK = {"primary": 0, "secondary": 1, "blog": 2, "forum": 3, "weak": 4}
_CERTAINTY_RANK = {"high": 0, "medium": 1, "low": 2}

# ---------------------------------------------------------------------------
# 主入口
# ---------------------------------------------------------------------------

def run(args: Any) -> Dict[str, Any]:
    """深度研究工作流主入口。

    Args:
        args: 研究问题字符串，例如 "量子计算的最新进展"

    Returns:
        包含 answer / findings / rejected / sources / stats 的字典
    """
    # ─── Phase 1: Plan — 分解问题为搜索线 ───
    agent_lib.phase("Plan")

    topic: str = ""
    if isinstance(args, str):
        topic = args.strip()
    elif isinstance(args, dict) and "question" in args:
        topic = str(args["question"]).strip()

    if not topic:
        return {"error": "未提供研究问题。请将问题作为 args 传入。"}

    plan = agent_lib.agent(
        "你正在规划一轮研究搜索。将下面的问题转化为互补的网络搜索。\n\n"
        "## 问题\n" + topic + "\n\n"
        "## 要产出什么\n"
        "五条网络搜索查询，从不同方向共同逼近问题。选择适合主题的方向。可参考以下模式：\n"
        "- 概述 · 技术/学术深度 · 最新进展 · 质疑/反对观点 · 实践者笔记\n"
        "- 临床问题可分为：机制 · 常见原因 · 危险相似症 · 指南来源 · 警示信号\n"
        "- 软件问题可分为：当前最佳实践 · 实测基准 · 已知限制 · 实际使用者 · 成本与权衡\n\n"
        "保持每条查询足够精确以获取高信噪比页面。不要让两条查询重叠。\n"
        "返回问题（原样或轻微整理）、一行策略和搜索线。\n\n"
        "仅返回结构化输出。",
        schema=PLAN_SHAPE,
        label="plan",
    )

    if not plan:
        return {"error": "规划步骤未产出结果 — 无法将问题分解为搜索。"}

    agent_lib.log(f"Q: {topic[:80]}{'…' if len(topic) > 80 else ''}")
    agent_lib.log(
        f"分解为 {len(plan['lines'])} 条线: "
        + ", ".join(line["topic"] for line in plan["lines"])
    )

    # ─── Phase 2: Search — 并行搜索 ───
    agent_lib.phase("Search")

    # URL 去重簿记
    taken: Dict[str, Dict[str, str]] = {}   # canon_url -> {line, title}
    repeats: List[Dict[str, Any]] = []
    overflow: List[Dict[str, Any]] = []
    slots_left: int = SOURCE_BUDGET

    # 为每条搜索线构建 agent thunk
    search_thunks = []
    for line in plan["lines"]:
        prompt = (
            "你是几名研究员之一，每人追踪不同的调查线。\n\n"
            f"总体问题：\"{topic}\"\n\n"
            f"你的线：**{line['topic']}**"
            + (f" — {line['why']}" if line.get("why") else "")
            + "\n"
            f"建议查询：`{line['query']}`\n\n"
            "运行 WebSearch（如果你能做得更好可以优化查询），返回 4-6 条最有用的结果。\n"
            "根据总体问题判断有用性，而非仅针对你的查询。排除内容农场和 SEO 垃圾。\n"
            "为每条结果写一行说明其重要性。\n\n"
            "仅返回结构化输出。"
        )
        search_thunks.append(
            lambda p=prompt, l=line: agent_lib.agent(
                p, schema=HITS_SHAPE, label=f"search:{l['topic']}"
            )
        )

    # 并行执行搜索
    search_results = agent_lib.parallel(search_thunks)

    # ─── Phase 3: Extract — 去重 URL，读取源码，提取事实 ───
    agent_lib.phase("Extract")

    all_sources: List[Dict[str, Any]] = []
    all_facts: List[Dict[str, Any]] = []

    for i, result in enumerate(search_results):
        if not result or not result.get("hits"):
            continue

        line_topic = plan["lines"][i]["topic"]
        hits = result["hits"]

        # 按 fit 排序：high → medium → low
        hits_sorted = sorted(hits, key=lambda h: _FIT_RANK.get(h.get("fit", "low"), 2))

        # 去重 + 预算控制
        fresh_hits: List[Dict[str, Any]] = []
        for hit in hits_sorted:
            key = _canon_url(hit["url"])
            if key in taken:
                repeats.append({**hit, "line": line_topic, "sameAs": taken[key]})
                continue
            if slots_left <= 0 and _FIT_RANK.get(hit.get("fit", "low"), 2) >= 1:
                overflow.append({**hit, "line": line_topic})
                continue
            taken[key] = {"line": line_topic, "title": hit.get("title", "")}
            slots_left -= 1
            fresh_hits.append(hit)

        if len(fresh_hits) < len(hits):
            agent_lib.log(
                f"{line_topic}: {len(fresh_hits)} fresh "
                f"({len(hits) - len(fresh_hits)} dropped)"
            )

        # 为每个新鲜 URL 构建 read agent thunk
        read_thunks = []
        for source in fresh_hits:
            read_prompt = (
                "阅读一个来源并提取可核查的事实。\n\n"
                f"总体问题：\"{topic}\"\n\n"
                f"**URL：** {source['url']}\n"
                f"**标题：** {source['title']}\n"
                f"**来源线：** \"{line_topic}\"\n\n"
                "## 步骤\n"
                "1. 用 WebFetch 获取页面。\n"
                "2. 判断来源层级：primary（研究/机构本身），secondary（报道），"
                "blog/opinion，forum，或 weak/unreliable。\n"
                "3. 提取 2-5 条与问题相关的可证伪事实。每条事实必须：\n"
                "   - 陈述具体可核查的内容（不要含糊其辞）\n"
                "   - 逐字引用来源作为支撑\n"
                "   - 相对于问题标记为 key / support / aside\n"
                "4. 如果能找到发布日期则记录。\n\n"
                "如果页面无法加载、付费墙阻挡或离题，返回 facts: [] 和 tier: \"weak\"。\n\n"
                "仅返回结构化输出。"
            )
            read_thunks.append(
                lambda p=read_prompt, s=source, lt=line_topic: _read_source(
                    p, s, lt
                )
            )

        if read_thunks:
            read_results = agent_lib.parallel(read_thunks)
            for src_info in read_results:
                if src_info:
                    all_sources.append(src_info)
                    all_facts.extend(src_info.get("facts", []))

    # 按权重和层级排序，取前 FACT_CAP 条
    top_facts = sorted(
        all_facts,
        key=lambda f: (
            _WEIGHT_RANK.get(f.get("weight", "aside"), 2),
            _TIER_RANK.get(f.get("tier", "weak"), 4),
        ),
    )[:FACT_CAP]

    agent_lib.log(
        f"读取 {len(all_sources)} 个来源 → {len(all_facts)} 条事实 → "
        f"验证前 {len(top_facts)} 条"
    )

    if not top_facts:
        return {
            "question": topic,
            "answer": (
                f"无法提取任何事实。读取了 {len(all_sources)} 个来源，"
                f"全部为空或失败。{len(repeats)} 个重复 URL，"
                f"{len(overflow)} 个超出读取预算。"
            ),
            "findings": [],
            "rejected": [],
            "sources": [
                {"url": s["url"], "tier": s.get("tier", "weak")}
                for s in all_sources
            ],
            "stats": {
                "lines": len(plan["lines"]),
                "sources": len(all_sources),
                "facts": 0,
                "repeats": len(repeats),
            },
        }

    # ─── Phase 4: Group — 合并相同事实 ───
    agent_lib.phase("Group")

    # 构建事实索引文本供 group prompt 使用
    facts_text = "\n".join(
        f"{i}: {f['statement']} — {f['sourceUrl']} ({f.get('tier', 'weak')})"
        for i, f in enumerate(top_facts)
    )

    grouped = agent_lib.agent(
        "将下面断言相同内容的事实合并，使每条断言只被核查一次。\n\n"
        f"总体问题：\"{topic}\"\n\n"
        "仅合并做出相同声明的事实（即使措辞不同或来自不同来源）。"
        "如果不确定，保持分开 — 将两条不同的事实合并可能让不可靠的搭可靠事实的便车。\n\n"
        "## 事实（索引: 声明 — 来源）\n" + facts_text + "\n\n"
        "每组返回一个规范表述、成员索引和合并的来源 URL。\n\n"
        "仅返回结构化输出。",
        schema=GROUP_SHAPE,
        label="group",
    )

    # 解析分组结果
    if grouped and grouped.get("groups"):
        groups: List[Dict[str, Any]] = []
        for g in grouped["groups"]:
            members = [idx for idx in g.get("members", []) if 0 <= idx < len(top_facts)]
            head = top_facts[members[0]] if members else top_facts[0]
            urls = list(set(g.get("urls") or [top_facts[idx]["sourceUrl"] for idx in members]))
            groups.append({
                **head,
                "statement": g.get("canonical", head["statement"]),
                "urls": urls,
            })
    else:
        # 分组失败，每条事实独立
        groups = [{**f, "urls": [f["sourceUrl"]]} for f in top_facts]

    agent_lib.log(f"合并 {len(top_facts)} 条事实 → {len(groups)} 个分组")

    # ─── Phase 5: Crosscheck — 对抗性陪审团验证 ───
    agent_lib.phase("Crosscheck")

    # 为每个分组构建 JURY_SIZE 个陪审员 thunk
    jury_thunks: List[Any] = []
    for fact in groups:
        for n in range(JURY_SIZE):
            crosscheck_prompt = (
                f"你是 {JURY_SIZE} 名陪审员中的第 {n + 1} 名，"
                "你的任务是试图推翻这条事实。\n\n"
                f"保持怀疑态度。{REJECT_QUORUM}/{JURY_SIZE} 名陪审员投反对票将否决该事实。\n\n"
                f"## 范围内的问题\n{topic}\n\n"
                f"## 受审事实\n\"{fact['statement']}\"\n\n"
                f"**来源：** {fact.get('sourceUrl', 'unknown')} ({fact.get('tier', 'weak')})\n"
                f"**支撑引用：** \"{fact.get('excerpt', '')}\"\n\n"
                "## 逐一核查\n"
                "1. 引用是否真的支撑事实，还是事实超出了引用范围？\n"
                "2. 搜索矛盾证据 — 是否有可信来源不同意或提出重大保留？\n"
                "3. 来源是否足够有力来支撑如此大胆的声明？（大声明需要一手来源）\n"
                "4. 是否已过时？（检查日期 — 快速变化领域中的旧事实可疑）\n"
                "5. 是否是营销文案、新闻稿、精选数字或论坛闲聊？\n\n"
                "当以下情况投 **reject=true**：引用不支持 / 有矛盾 / 来源太弱 / 过时 / 是公关话术。\n"
                "仅当事实有充分支撑、最新且来源匹配其大胆程度时投 **reject=false**。\n"
                "真正不确定时投反对。你的理由必须具体。\n\n"
                "仅返回结构化输出。"
            )
            jury_thunks.append(
                lambda p=crosscheck_prompt, f=fact, idx=n: agent_lib.agent(
                    p,
                    schema=RULING_SHAPE,
                    label=f"j{idx}:{f['statement'][:40]}",
                )
            )

    # 并行执行所有陪审团投票
    all_rulings = agent_lib.parallel(jury_thunks)

    # 将扁平的 rulings 列表按 JURY_SIZE 分组回每个 fact
    judged: List[Dict[str, Any]] = []
    for i, fact in enumerate(groups):
        start = i * JURY_SIZE
        end = start + JURY_SIZE
        rulings = [r for r in all_rulings[start:end] if r is not None]

        rejects = sum(1 for r in rulings if r.get("reject"))
        abstain = JURY_SIZE - len(rulings)
        kept = len(rulings) >= REJECT_QUORUM and rejects < REJECT_QUORUM

        tally_str = f"{len(rulings) - rejects}-{rejects}"
        if abstain > 0:
            tally_str += f" ({abstain} abstain)"
        status = "✓" if kept else "✗"
        agent_lib.log(f"\"{fact['statement'][:50]}…\": {tally_str} {status}")

        judged.append({
            **fact,
            "rulings": rulings,
            "rejectCount": rejects,
            "kept": kept,
        })

    upheld = [f for f in judged if f["kept"]]
    dropped = [f for f in judged if not f["kept"]]
    agent_lib.log(
        f"交叉验证完成: {len(judged)} 条事实 → "
        f"{len(upheld)} 条通过, {len(dropped)} 条否决"
    )

    if not upheld:
        return {
            "question": topic,
            "answer": (
                f"全部 {len(judged)} 条事实在交叉验证中被否决。"
                "结论不确定 — 来源可能较弱或声明过度。"
            ),
            "findings": [],
            "rejected": [
                {
                    "statement": f["statement"],
                    "tally": f"{len(f['rulings']) - f['rejectCount']}-{f['rejectCount']}",
                    "source": f.get("sourceUrl", ""),
                }
                for f in dropped
            ],
            "sources": [
                {"url": s["url"], "tier": s.get("tier", "weak"), "factCount": len(s.get("facts", []))}
                for s in all_sources
            ],
            "stats": {
                "lines": len(plan["lines"]),
                "sources": len(all_sources),
                "facts": len(all_facts),
                "checked": len(judged),
                "upheld": 0,
                "dropped": len(dropped),
            },
        }

    # ─── Phase 6: Report — 生成最终报告 ───
    agent_lib.phase("Report")

    # 构建通过验证的事实摘要
    digest_parts: List[str] = []
    for i, f in enumerate(upheld):
        keep_rulings = [r for r in f["rulings"] if not r.get("reject")]
        top_ruling = min(
            keep_rulings,
            key=lambda r: _CERTAINTY_RANK.get(r.get("certainty", "low"), 2),
        ) if keep_rulings else None
        cites = ", ".join(f.get("urls", [f.get("sourceUrl", "")]))
        part = (
            f"### [{i}] {f['statement']}\n"
            f"Tally: {len(f['rulings']) - f['rejectCount']}-{f['rejectCount']} "
            f"· Sources: {cites} ({f.get('tier', 'weak')})\n"
            f"Quote: \"{f.get('excerpt', '')}\"\n"
        )
        if top_ruling:
            part += f"Juror basis ({top_ruling.get('certainty', 'low')}): {top_ruling.get('reason', '')}\n"
        digest_parts.append(part)

    digest = "\n".join(digest_parts)

    # 被否决事实的摘要
    dropped_digest = ""
    if dropped:
        dropped_lines = [
            f"- \"{f['statement']}\" ({f.get('sourceUrl', '')}, "
            f"tally {len(f['rulings']) - f['rejectCount']}-{f['rejectCount']})"
            for f in dropped
        ]
        dropped_digest = (
            "\n## 交叉验证中被否决（透明度展示）\n"
            + "\n".join(dropped_lines)
        )

    report = agent_lib.agent(
        "## 撰写研究报告\n\n"
        f"**问题：** {topic}\n\n"
        f"{len(upheld)} 条事实通过了 {JURY_SIZE} 人陪审团的交叉验证。"
        "合并剩余重复项并撰写报告。\n\n"
        "## 通过验证的事实\n" + digest + "\n" + dropped_digest + "\n\n"
        "## 如何撰写\n"
        "1. 合并陈述相同内容的事实，汇总其来源。\n"
        "2. 将相关事实组织为连贯的发现，每条都回应问题。\n"
        "3. 为每条发现评定确定性：high（多个一手来源，陪审团一致），"
        "medium（二手来源或陪审团分裂），low（单一来源或博客级别）。\n"
        "4. 开头用 3-5 句话回答问题。\n"
        "5. 说明局限性：哪些不确定、哪些来源薄弱、哪些可能已过时。\n"
        "6. 以 2-4 个浮出但未获解答的问题结尾。\n\n"
        "仅返回结构化输出。",
        schema=REPORT_SHAPE,
        label="report",
    )

    if not report:
        # 报告步骤失败 — 直接返回通过验证的事实
        return {
            "question": topic,
            "answer": (
                f"报告步骤被跳过或失败 — 直接返回 {len(upheld)} 条已验证事实。"
            ),
            "findings": [],
            "upheld": [
                {
                    "statement": f["statement"],
                    "source": f.get("sourceUrl", ""),
                    "quote": f.get("excerpt", ""),
                    "tally": f"{len(f['rulings']) - f['rejectCount']}-{f['rejectCount']}",
                }
                for f in upheld
            ],
            "rejected": [
                {
                    "statement": f["statement"],
                    "tally": f"{len(f['rulings']) - f['rejectCount']}-{f['rejectCount']}",
                    "source": f.get("sourceUrl", ""),
                }
                for f in dropped
            ],
            "sources": [
                {"url": s["url"], "tier": s.get("tier", "weak"), "factCount": len(s.get("facts", []))}
                for s in all_sources
            ],
            "stats": {
                "lines": len(plan["lines"]),
                "sources": len(all_sources),
                "facts": len(all_facts),
                "checked": len(judged),
                "upheld": len(upheld),
                "dropped": len(dropped),
                "afterReport": 0,
            },
        }

    return {
        "question": topic,
        **report,
        "rejected": [
            {
                "statement": f["statement"],
                "tally": f"{len(f['rulings']) - f['rejectCount']}-{f['rejectCount']}",
                "source": f.get("sourceUrl", ""),
            }
            for f in dropped
        ],
        "sources": [
            {
                "url": s["url"],
                "tier": s.get("tier", "weak"),
                "line": s.get("line", ""),
                "factCount": len(s.get("facts", [])),
            }
            for s in all_sources
        ],
        "stats": {
            "lines": len(plan["lines"]),
            "sourcesRead": len(all_sources),
            "factsFound": len(all_facts),
            "factsChecked": len(judged),
            "upheld": len(upheld),
            "dropped": len(dropped),
            "afterReport": len(report.get("findings", [])),
            "repeatUrls": len(repeats),
            "overBudget": len(overflow),
            "agentRuns": (
                1  # plan
                + len(plan["lines"])  # search
                + len(all_sources)  # read
                + 1  # group
                + (len(groups) * JURY_SIZE)  # crosscheck
                + 1  # report
            ),
        },
    }


# ---------------------------------------------------------------------------
# 内部辅助：读取单个来源并提取事实
# ---------------------------------------------------------------------------

def _read_source(
    prompt: str, source: Dict[str, Any], line_topic: str
) -> Optional[Dict[str, Any]]:
    """调用 agent 读取单个来源，返回来源信息 + 提取的事实。

    Args:
        prompt: 发送给 agent 的读取提示
        source: 包含 url/title 的来源字典
        line_topic: 所属搜索线主题

    Returns:
        包含 url/title/line/tier/published/facts 的字典，或 None
    """
    out = agent_lib.agent(prompt, schema=READ_SHAPE, label=f"read:{source.get('url', 'unknown')[:60]}")
    if not out:
        return None
    return {
        "url": source["url"],
        "title": source.get("title", ""),
        "line": line_topic,
        "tier": out.get("tier", "weak"),
        "published": out.get("published", ""),
        "facts": [
            {**f, "sourceUrl": source["url"], "tier": out.get("tier", "weak")}
            for f in out.get("facts", [])
        ],
    }