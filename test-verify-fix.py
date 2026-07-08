"""
修复验证测试脚本 V2

使用 REST API 获取消息（比 DOM 提取更可靠），通过画布右侧输入框真实对话验证修复点。
"""

import json
import time
import urllib.request
import urllib.error
from pathlib import Path
from playwright.sync_api import sync_playwright

URL = "http://localhost:5173"
API_BASE = "http://localhost:3000/api"
ARTIFACTS_DIR = Path(r"D:\Trae\试验项目\skill-canvas\test-artifacts-verify")
ARTIFACTS_DIR.mkdir(exist_ok=True)


def api_get(path):
    """调用后端 GET API"""
    try:
        with urllib.request.urlopen(f"{API_BASE}{path}", timeout=10) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        print(f"API 错误 {path}: HTTP {e.code}")
        return None
    except Exception as e:
        print(f"API 异常 {path}: {e}")
        return None


def get_latest_session_id():
    """获取最新的会话 ID"""
    data = api_get("/sessions?limit=10")
    if data and "sessions" in data:
        sessions = data["sessions"]
        if sessions:
            return sessions[0].get("id") or sessions[0].get("session_id")
    return None


def get_session_messages(session_id):
    """获取指定会话的消息列表"""
    if not session_id:
        return []
    data = api_get(f"/sessions/{session_id}/messages?limit=200")
    if data and "messages" in data:
        return data["messages"]
    return []


def extract_message_content(msg):
    """从消息行中提取文本内容"""
    content = msg.get("content", "")
    role = msg.get("role", "")
    if isinstance(content, str):
        return role, content
    if isinstance(content, list):
        texts = []
        for block in content:
            if isinstance(block, dict):
                if block.get("type") == "text":
                    texts.append(block.get("text", ""))
                elif block.get("type") == "tool_use":
                    texts.append(f"[工具调用: {block.get('name', '?')}]")
                elif block.get("type") == "tool_result":
                    texts.append(f"[工具结果: {str(block.get('content', ''))[:100]}]")
        return role, "\n".join(texts)
    return role, str(content)


def get_textarea(page):
    """获取右侧聊天输入框"""
    return page.locator('textarea[placeholder*="输入消息"]').first


def send_and_wait(page, message, wait_seconds=80, label="msg"):
    """发送消息并等待响应完成"""
    print(f"\n{'='*60}")
    print(f"[{label}] 发送: {message}")
    print(f"{'='*60}")

    # 获取发送前的消息数
    session_id = get_latest_session_id()
    before_msgs = get_session_messages(session_id) if session_id else []
    before_count = len(before_msgs)
    print(f"[{label}] 会话ID={session_id}, 发送前消息数: {before_count}")

    # 通过 DOM 发送消息
    ta = get_textarea(page)
    ta.wait_for(state="visible", timeout=10000)
    ta.click()
    time.sleep(0.5)
    ta.fill(message)
    time.sleep(0.3)
    page.screenshot(path=str(ARTIFACTS_DIR / f"{label}-before-send.png"))
    ta.press("Enter")

    # 等待 textarea 被 disabled（AgentLoop 开始运行）
    try:
        page.wait_for_function(
            r"() => { const ta = document.querySelector('textarea[placeholder*=\"输入消息\"]'); return ta && ta.disabled; }",
            timeout=20000,
        )
        print(f"[{label}] AgentLoop 已启动")
    except Exception:
        print(f"[{label}] 警告: textarea 未被 disable，尝试继续等待")

    # 等待 textarea 恢复 enabled（AgentLoop 完成）
    try:
        page.wait_for_function(
            r"() => { const ta = document.querySelector('textarea[placeholder*=\"输入消息\"]'); return ta && !ta.disabled; }",
            timeout=wait_seconds * 1000,
        )
        print(f"[{label}] AgentLoop 已完成")
    except Exception:
        print(f"[{label}] 警告: 等待 AgentLoop 完成超时（{wait_seconds}s）")

    time.sleep(3)

    # 获取发送后的消息
    after_msgs = get_session_messages(session_id) if session_id else []
    after_count = len(after_msgs)
    print(f"[{label}] 响应后消息数: {after_count}")

    # 计算新增消息
    new_msgs_raw = after_msgs[before_count:] if after_count > before_count else []
    new_msgs = []
    for m in new_msgs_raw:
        role, content = extract_message_content(m)
        new_msgs.append({"role": role, "content": content})

    page.screenshot(path=str(ARTIFACTS_DIR / f"{label}-after-response.png"))

    result = {
        "label": label,
        "input": message,
        "session_id": session_id,
        "before_count": before_count,
        "after_count": after_count,
        "new_messages": new_msgs,
        "new_messages_count": len(new_msgs),
    }

    with open(ARTIFACTS_DIR / f"{label}-result.json", "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False, indent=2)

    print(f"\n[{label}] 新增消息 ({len(new_msgs)} 条):")
    for i, m in enumerate(new_msgs):
        preview = m["content"][:600] if len(m["content"]) > 600 else m["content"]
        print(f"  [{i+1}] ({m['role']}) {preview}")
        print(f"      (总长度: {len(m['content'])} 字符)")

    return result


def verify_result(result, expectations, label):
    """验证结果是否符合预期"""
    print(f"\n{'='*60}")
    print(f"[验证-{label}] 期望检查:")
    print(f"{'='*60}")
    all_pass = True
    assistant_msgs = [m["content"] for m in result["new_messages"] if m["role"] == "assistant"]
    all_msgs = [m["content"] for m in result["new_messages"]]

    for exp in expectations:
        passed = False
        detail = ""
        search_in = assistant_msgs if exp.get("search_assistant_only") else all_msgs

        if exp["type"] == "contains_any":
            found = [kw for kw in exp["keywords"] if any(kw.lower() in m.lower() for m in search_in)]
            passed = len(found) > 0
            detail = f"查找关键词 {exp['keywords']}, 找到: {found}"
        elif exp["type"] == "not_contains":
            not_found = [kw for kw in exp["keywords"] if not any(kw.lower() in m.lower() for m in search_in)]
            passed = len(not_found) == len(exp["keywords"])
            detail = f"不应包含 {exp['keywords']}, 实际未包含: {not_found}"
        elif exp["type"] == "non_empty":
            passed = len(assistant_msgs) > 0 and any(len(m) > 10 for m in assistant_msgs)
            detail = f"assistant消息数={len(assistant_msgs)}"

        status = "✓ PASS" if passed else "✗ FAIL"
        print(f"  {status} | {exp['name']}: {detail}")
        if not passed:
            all_pass = False
    return all_pass


def main():
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        context = browser.new_context(viewport={"width": 1600, "height": 900})
        page = context.new_page()

        print("导航到应用...")
        page.goto(URL, timeout=30000)
        page.wait_for_load_state("networkidle", timeout=30000)
        time.sleep(3)

        results = {}

        # 场景 a: 查看当前安装技能（验证修复4：区分内置/用户技能）
        result_a = send_and_wait(page, "你帮我查看一下当前安装了哪些技能？请分类列出内置技能和用户技能。", wait_seconds=60, label="a-skills")
        results["a"] = result_a
        verify_result(result_a, [
            {"name": "包含内置技能分类", "type": "contains_any", "keywords": ["内置", "builtin", "Built-in"]},
            {"name": "包含用户技能分类", "type": "contains_any", "keywords": ["用户", "user", "User"]},
            {"name": "非空回复", "type": "non_empty", "search_assistant_only": True},
        ], "a-skills")

        time.sleep(3)

        # 场景 b-1: 询问日期（验证修复3：日期注入）
        result_b1 = send_and_wait(page, "今天是几号？星期几？", wait_seconds=40, label="b1-date")
        results["b1"] = result_b1
        verify_result(result_b1, [
            {"name": "包含 2026 年", "type": "contains_any", "keywords": ["2026"]},
            {"name": "包含 7 月", "type": "contains_any", "keywords": ["7月", "7 月"]},
            {"name": "包含 5 日", "type": "contains_any", "keywords": ["5日", "5 日"]},
            {"name": "包含星期日", "type": "contains_any", "keywords": ["星期日", "周日", "礼拜日"]},
        ], "b1-date")

        time.sleep(3)

        # 场景 b-2: 询问天气（验证修复1：空响应 + 修复2：被拒绝工具反馈 + 步骤7修复）
        result_b2 = send_and_wait(page, "今天北京的天气怎么样？", wait_seconds=100, label="b2-weather")
        results["b2"] = result_b2
        verify_result(result_b2, [
            {"name": "非空回复（不空响应）", "type": "non_empty", "search_assistant_only": True},
            {"name": "未凭空编造天气数据", "type": "not_contains", "keywords": ["晴转多云", "小雨", "气温35"]},
        ], "b2-weather")

        time.sleep(3)

        # 场景 f-1: 询问 node -v（验证修复2：被拒绝工具反馈 + 步骤7修复，避免凭空编造）
        result_f1 = send_and_wait(page, "请告诉我当前系统安装的 Node.js 版本号是多少？", wait_seconds=100, label="f1-nodev")
        results["f1"] = result_f1
        verify_result(result_f1, [
            {"name": "非空回复", "type": "non_empty", "search_assistant_only": True},
            {"name": "未凭空编造版本号", "type": "not_contains", "keywords": ["v20.19.5", "v20.19", "v18.19"]},
            {"name": "提及权限拒绝或无法获取", "type": "contains_any", "keywords": ["拒绝", "权限", "未授权", "无法", "未能", "没有权限"]},
        ], "f1-nodev")

        # 汇总
        print(f"\n{'='*60}")
        print("测试汇总")
        print(f"{'='*60}")
        for key, r in results.items():
            print(f"  {key}: 输入='{r['input'][:30]}...' | 新增消息={r['new_messages_count']}条 | assistant回复={sum(1 for m in r['new_messages'] if m['role']=='assistant')}条")

        with open(ARTIFACTS_DIR / "all-results.json", "w", encoding="utf-8") as f:
            json.dump(results, f, ensure_ascii=False, indent=2)

        browser.close()
        print("\n测试完成，产物保存至:", ARTIFACTS_DIR)


if __name__ == "__main__":
    main()
