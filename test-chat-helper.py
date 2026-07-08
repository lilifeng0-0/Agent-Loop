"""
通过浏览器真实操作右侧聊天输入框，发送消息并验证 LLM 输出。
使用 DOM 监测方式获取响应（不依赖 store 全局变量）。

用法：
  python test-chat-helper.py "<消息内容>" [输出文件名] [等待秒数]
"""
import json
import sys
import time
from pathlib import Path
from playwright.sync_api import sync_playwright

URL = "http://localhost:5173"
OUT_DIR = Path(__file__).parent / "test-artifacts"
OUT_DIR.mkdir(exist_ok=True)


def get_textarea(page):
    """获取右侧聊天输入框。"""
    # 优先按 placeholder 匹配
    ta = page.locator('textarea[placeholder*="输入消息"]').first
    try:
        ta.wait_for(state="visible", timeout=8000)
        return ta
    except Exception:
        # 退回到第一个 textarea
        ta = page.locator('textarea').first
        ta.wait_for(state="visible", timeout=8000)
        return ta


def is_running(page) -> bool:
    """判断 AgentLoop 是否正在运行。
    运行中时 textarea 的 disabled 属性为 true，或 placeholder 变为"运行中..."。"""
    state = page.evaluate("""
        () => {
            const ta = document.querySelector('textarea[placeholder*="输入消息"], textarea');
            if (!ta) return { disabled: false, placeholder: '' };
            return { disabled: ta.disabled, placeholder: ta.placeholder };
        }
    """)
    return bool(state.get("disabled")) or "运行中" in state.get("placeholder", "")


def extract_messages(page) -> list:
    """从 DOM 提取所有消息。返回 [{role, content, tool_calls}]。"""
    js_code = r"""
        () => {
            const result = [];
            const msgNodes = document.querySelectorAll('.msg-animate');
            msgNodes.forEach(node => {
                const text = node.innerText || '';
                const style = node.getAttribute('style') || '';
                const isUserAlign = style.includes('flex-end');
                const isAssistant = text.startsWith('Assistant') || text.indexOf('\nAssistant') !== -1;
                const toolCallNodes = node.querySelectorAll('.expandable-row');
                const toolCalls = [];
                toolCallNodes.forEach(tc => {
                    toolCalls.push(tc.innerText || '');
                });
                let role = 'unknown';
                let content = text;
                if (isAssistant) {
                    role = 'assistant';
                    content = text.replace(/^Assistant[^\n]*\n?/, '').trim();
                } else if (isUserAlign) {
                    role = 'user';
                }
                result.push({ role, content, toolCalls });
            });
            return result;
        }
    """
    return page.evaluate(js_code)


def send_and_wait(page, message: str, wait_seconds: int = 90, label: str = "chat") -> dict:
    """发送消息并等待响应完成。"""
    console_logs = []
    page.on("console", lambda msg: console_logs.append(f"[{msg.type}] {msg.text}"))

    textarea = get_textarea(page)
    textarea.click()
    textarea.fill(message)
    time.sleep(0.3)
    page.screenshot(path=str(OUT_DIR / f"{label}-before-send.png"), full_page=False)

    # 记录发送前的消息数量
    msgs_before = extract_messages(page)
    n_before = len(msgs_before)

    # 按 Enter 发送
    textarea.press("Enter")

    # 等待响应开始（textarea 变为 disabled）
    started = False
    for _ in range(15):
        time.sleep(0.5)
        if is_running(page):
            started = True
            break
    if not started:
        print(f"[warn] 发送后 7.5s 内未检测到 isRunning，可能发送失败或 LLM 未配置")

    # 等待响应完成（textarea 恢复 enabled）
    start_time = time.time()
    last_assistant_content = ""
    stable_count = 0
    finished = False
    while time.time() - start_time < wait_seconds:
        time.sleep(2)
        running = is_running(page)
        msgs = extract_messages(page)
        assistant_msgs = [m for m in msgs if m["role"] == "assistant"]
        if assistant_msgs:
            cur = assistant_msgs[-1]["content"]
            if not running and cur == last_assistant_content and cur:
                stable_count += 1
                if stable_count >= 2:
                    finished = True
                    break
            else:
                stable_count = 0
                last_assistant_content = cur
        if not running and assistant_msgs:
            finished = True
            break

    page.screenshot(path=str(OUT_DIR / f"{label}-after-response.png"), full_page=False)
    msgs_after = extract_messages(page)

    return {
        "user_msg": message,
        "started_running": started,
        "finished": finished,
        "messages_before_count": n_before,
        "messages_after": msgs_after,
        "assistant_msgs": [m["content"] for m in msgs_after if m["role"] == "assistant"],
        "tool_calls": [tc for m in msgs_after for tc in m.get("toolCalls", [])],
        "logs": console_logs,
    }


def main():
    if len(sys.argv) < 2:
        print("用法: python test-chat-helper.py \"<消息>\" [label] [wait_seconds]")
        sys.exit(1)
    message = sys.argv[1]
    label = sys.argv[2] if len(sys.argv) > 2 else "chat"
    wait_seconds = int(sys.argv[3]) if len(sys.argv) > 3 else 90

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        context = browser.new_context(viewport={"width": 1440, "height": 900})
        page = context.new_page()

        print(f"[1] 访问 {URL}")
        page.goto(URL, wait_until="domcontentloaded", timeout=30000)
        page.wait_for_load_state("networkidle", timeout=15000)
        page.wait_for_timeout(2000)

        print(f"[2] 发送消息 ({len(message)} 字符): {message[:80]}...")
        result = send_and_wait(page, message, wait_seconds=wait_seconds, label=label)

        print("\n========== 测试结果 ==========")
        print(f"用户消息: {result['user_msg']}")
        print(f"开始运行: {result['started_running']}")
        print(f"完成: {result['finished']}")
        print(f"消息数（发送前）: {result['messages_before_count']}")
        print(f"消息数（发送后）: {len(result['messages_after'])}")
        print(f"\n助手回复数量: {len(result['assistant_msgs'])}")
        for i, msg in enumerate(result["assistant_msgs"]):
            print(f"\n--- Assistant 消息 {i+1} ({len(msg)} 字符) ---")
            print(msg[:4000])
            if len(msg) > 4000:
                print(f"... (剩余 {len(msg)-4000} 字符省略)")
        print(f"\n工具调用: {len(result['tool_calls'])} 个")
        for tc in result["tool_calls"][:15]:
            print(f"  - {tc[:200]}")
        print(f"\n浏览器日志 ({len(result['logs'])} 条):")
        for log in result["logs"][-30:]:
            print(f"  {log}")

        out_file = OUT_DIR / f"{label}-result.json"
        with open(out_file, "w", encoding="utf-8") as f:
            json.dump(result, f, ensure_ascii=False, indent=2)
        print(f"\n完整结果已保存到: {out_file}")

        browser.close()


if __name__ == "__main__":
    main()
