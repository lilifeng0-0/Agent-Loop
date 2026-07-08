"""诊断页面结构，找到正确的聊天输入框和消息选择器"""
import time
from playwright.sync_api import sync_playwright

URL = "http://localhost:5173"

with sync_playwright() as p:
    browser = p.chromium.launch(headless=True)
    page = browser.new_page(viewport={"width": 1600, "height": 900})
    page.goto(URL, timeout=30000)
    page.wait_for_load_state("networkidle", timeout=30000)
    time.sleep(3)

    # 检查所有 textarea
    textareas = page.evaluate(r"""
() => {
    return [...document.querySelectorAll('textarea')].map(t => ({
        placeholder: t.placeholder,
        className: t.className,
        disabled: t.disabled,
        id: t.id,
        visible: t.offsetParent !== null,
    }));
}
""")
    print("=== 所有 textarea ===")
    for i, ta in enumerate(textareas):
        print(f"  [{i}] placeholder='{ta['placeholder']}' class='{ta['className'][:80]}' disabled={ta['disabled']} visible={ta['visible']}")

    # 检查所有 input
    inputs = page.evaluate(r"""
() => {
    return [...document.querySelectorAll('input[type="text"], input:not([type])')].map(t => ({
        placeholder: t.placeholder,
        className: t.className,
        visible: t.offsetParent !== null,
    }));
}
""")
    print("\n=== 所有 text input ===")
    for i, inp in enumerate(inputs):
        print(f"  [{i}] placeholder='{inp['placeholder']}' class='{inp['className'][:80]}' visible={inp['visible']}'")

    # 检查所有 button
    buttons = page.evaluate(r"""
() => {
    return [...document.querySelectorAll('button')].slice(0, 20).map(b => ({
        text: b.textContent?.trim().slice(0, 30),
        className: b.className.slice(0, 80),
        visible: b.offsetParent !== null,
    }));
}
""")
    print("\n=== 前 20 个 button ===")
    for i, btn in enumerate(buttons):
        print(f"  [{i}] text='{btn['text']}' class='{btn['className'][:60]}' visible={btn['visible']}'")

    # 检查页面是否需要先选择节点/创建会话
    print("\n=== 页面 body 文本前 2000 字符 ===")
    body_text = page.evaluate("() => document.body.textContent.slice(0, 2000)")
    print(body_text)

    page.screenshot(path=r"D:\Trae\试验项目\skill-canvas\test-artifacts-verify\diagnose.png", full_page=True)

    browser.close()
