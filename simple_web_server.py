#!/usr/bin/env python3
"""
简单的 Python Web 服务器
支持：静态文件服务、路由分发、GET/POST 请求
"""

import os
import json
import socket
import threading
import mimetypes
from urllib.parse import urlparse, parse_qs
from datetime import datetime


# ============================================================
# 简单的 HTTP 请求/响应解析与构建
# ============================================================

class HTTPRequest:
    """HTTP 请求对象"""

    def __init__(self, method, path, headers, query_params, body):
        self.method = method          # GET, POST, PUT, DELETE ...
        self.path = path              # /index.html
        self.headers = headers        # {"Content-Type": "application/json"}
        self.query_params = query_params  # {"name": ["value"]}
        self.body = body              # 原始请求体字符串


class HTTPResponse:
    """HTTP 响应对象"""

    def __init__(self, status_code=200, body=b"", content_type="text/html; charset=utf-8", headers=None):
        self.status_code = status_code
        self.body = body
        self.content_type = content_type
        self.headers = headers or {}

    def to_bytes(self):
        """将响应对象转为 HTTP 响应字节流"""
        status_map = {
            200: b"200 OK",
            201: b"201 Created",
            204: b"204 No Content",
            301: b"301 Moved Permanently",
            302: b"302 Found",
            400: b"400 Bad Request",
            403: b"403 Forbidden",
            404: b"404 Not Found",
            405: b"405 Method Not Allowed",
            500: b"500 Internal Server Error",
        }

        status_line = b"HTTP/1.1 " + status_map.get(self.status_code, b"200 OK") + b"\r\n"
        headers = [
            b"Content-Type: " + self.content_type.encode(),
            b"Content-Length: " + str(len(self.body)).encode(),
            b"Connection: close",
            b"Server: SimplePyServer/1.0",
            b"Date: " + datetime.utcnow().strftime("%a, %d %b %Y %H:%M:%S GMT").encode(),
        ]

        # 添加自定义头
        for key, value in self.headers.items():
            headers.append(f"{key}: {value}".encode())

        return status_line + b"\r\n".join(headers) + b"\r\n\r\n" + self.body


# ============================================================
# 路由注册与请求分发
# ============================================================

class Router:
    """简单的路由分发器"""

    def __init__(self):
        self.routes = {}  # {"GET": {"/path": handler}}

    def add_route(self, method, path, handler):
        """注册路由"""
        if method not in self.routes:
            self.routes[method] = {}
        self.routes[method][path] = handler

    def get(self, path):
        """装饰器：注册 GET 路由"""
        def wrapper(handler):
            self.add_route("GET", path, handler)
            return handler
        return wrapper

    def post(self, path):
        """装饰器：注册 POST 路由"""
        def wrapper(handler):
            self.add_route("POST", path, handler)
            return handler
        return wrapper

    def resolve(self, method, path):
        """解析请求路径，返回对应的处理函数"""
        method_routes = self.routes.get(method, {})
        # 精确匹配
        if path in method_routes:
            return method_routes[path], {}

        # 参数化路由匹配 /users/123 -> /users/:id
        for route_path, handler in method_routes.items():
            route_parts = route_path.split("/")
            path_parts = path.split("/")

            if len(route_parts) != len(path_parts):
                continue

            params = {}
            match = True
            for rp, pp in zip(route_parts, path_parts):
                if rp.startswith(":"):
                    params[rp[1:]] = pp
                elif rp != pp:
                    match = False
                    break

            if match:
                return handler, params

        return None, {}


# ============================================================
# 核心 Web 服务器
# ============================================================

class SimpleWebServer:
    """简单但功能完整的 Web 服务器"""

    def __init__(self, host="127.0.0.1", port=8080, static_dir="www"):
        self.host = host
        self.port = port
        self.static_dir = static_dir  # 静态文件目录
        self.router = Router()
        self.middlewares = []  # 中间件列表
        self._register_default_routes()

    def _register_default_routes(self):
        """注册默认路由"""

        @self.router.get("/")
        def index_handler(request, **params):
            html = """
            <!DOCTYPE html>
            <html lang="zh-CN">
            <head>
                <meta charset="UTF-8">
                <meta name="viewport" content="width=device-width, initial-scale=1.0">
                <title>Simple Python Web Server</title>
                <style>
                    * { margin: 0; padding: 0; box-sizing: border-box; }
                    body {
                        font-family: -apple-system, 'Segoe UI', Roboto, sans-serif;
                        background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
                        min-height: 100vh;
                        display: flex;
                        align-items: center;
                        justify-content: center;
                        padding: 20px;
                    }
                    .card {
                        background: white;
                        border-radius: 20px;
                        padding: 40px;
                        max-width: 650px;
                        width: 100%;
                        box-shadow: 0 20px 60px rgba(0,0,0,0.3);
                    }
                    h1 {
                        color: #333;
                        font-size: 28px;
                        margin-bottom: 15px;
                    }
                    .badge {
                        display: inline-block;
                        background: #667eea;
                        color: white;
                        padding: 4px 14px;
                        border-radius: 20px;
                        font-size: 14px;
                        margin-bottom: 20px;
                    }
                    .info {
                        background: #f5f7ff;
                        border-radius: 12px;
                        padding: 20px;
                        margin: 20px 0;
                    }
                    .info p {
                        margin: 8px 0;
                        color: #555;
                        font-size: 15px;
                    }
                    .info span {
                        color: #333;
                        font-weight: 600;
                    }
                    .links {
                        display: flex;
                        gap: 12px;
                        flex-wrap: wrap;
                        margin-top: 20px;
                    }
                    .links a {
                        display: inline-block;
                        padding: 10px 20px;
                        background: #667eea;
                        color: white;
                        text-decoration: none;
                        border-radius: 10px;
                        font-size: 14px;
                        transition: transform 0.2s;
                    }
                    .links a:hover { transform: translateY(-2px); }
                    .links a.green { background: #2ecc71; }
                    .links a.orange { background: #e67e22; }
                    .footer {
                        margin-top: 25px;
                        padding-top: 15px;
                        border-top: 1px solid #eee;
                        font-size: 13px;
                        color: #999;
                        text-align: center;
                    }
                </style>
            </head>
            <body>
                <div class="card">
                    <h1>🚀 服务器运行成功！</h1>
                    <div class="badge">Simple Python Web Server</div>
                    <div class="info">
                        <p><span>服务器地址：</span>http://{host}:{port}</p>
                        <p><span>当前时间：</span>{time}</p>
                        <p><span>Python 版本：</span>{python_version}</p>
                    </div>
                    <div class="links">
                        <a href="/about">📖 关于页面</a>
                        <a href="/api/hello" class="green">🌐 API 测试</a>
                        <a href="/api/now" class="orange">⏰ 当前时间</a>
                    </div>
                    <div class="footer">
                        💡 试试修改 <code>simple_web_server.py</code> 添加你自己的路由！
                    </div>
                </div>
            </body>
            </html>
            """.format(
                host=self.host,
                port=self.port,
                time=datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
                python_version=__import__("sys").version.split()[0]
            )
            return HTTPResponse(body=html.encode())

        @self.router.get("/about")
        def about_handler(request, **params):
            html = """
            <!DOCTYPE html>
            <html>
            <head><title>关于</title>
            <style>
                body { font-family: sans-serif; max-width: 700px; margin: 50px auto; padding: 20px;
                       background: #f9f9f9; line-height: 1.7; }
                h1 { color: #333; }
                code { background: #eee; padding: 2px 8px; border-radius: 4px; }
                pre { background: #1e1e2e; color: #cdd6f4; padding: 16px; border-radius: 10px; overflow-x: auto; }
            </style>
            </head>
            <body>
                <h1>📖 关于这个服务器</h1>
                <p>这是一个用 Python 标准库编写的简单 Web 服务器，<strong>不依赖任何第三方框架</strong>。</p>
                <h2>✨ 功能特性</h2>
                <ul>
                    <li>✅ 支持 GET / POST 请求</li>
                    <li>✅ 参数化路由（如 <code>/users/:id</code>）</li>
                    <li>✅ 静态文件服务</li>
                    <li>✅ JSON / HTML 响应</li>
                    <li>✅ 中间件支持</li>
                    <li>✅ 多线程并发处理</li>
                </ul>
                <h2>📂 静态文件</h2>
                <p>将 HTML/CSS/JS 文件放在 <code>www/</code> 目录下即可访问。</p>
                <p><a href="/">← 返回首页</a></p>
            </body>
            </html>
            """
            return HTTPResponse(body=html.encode())

        @self.router.get("/api/hello")
        def api_hello(request, **params):
            data = {
                "message": "你好！Hello! こんにちは！",
                "status": "success",
                "timestamp": datetime.now().isoformat()
            }
            return HTTPResponse(
                body=json.dumps(data, ensure_ascii=False).encode(),
                content_type="application/json; charset=utf-8"
            )

        @self.router.get("/api/now")
        def api_now(request, **params):
            now = datetime.now()
            data = {
                "datetime": now.strftime("%Y-%m-%d %H:%M:%S"),
                "timestamp": now.timestamp(),
                "timezone": "UTC",
                "year": now.year,
                "month": now.month,
                "day": now.day,
                "weekday": now.strftime("%A"),
            }
            return HTTPResponse(
                body=json.dumps(data, ensure_ascii=False).encode(),
                content_type="application/json; charset=utf-8"
            )

        @self.router.get("/api/echo")
        def api_echo(request, **params):
            """回显查询参数"""
            data = {
                "method": "GET",
                "path": request.path,
                "query_params": request.query_params,
                "headers": dict(request.headers),
            }
            return HTTPResponse(
                body=json.dumps(data, ensure_ascii=False, indent=2).encode(),
                content_type="application/json; charset=utf-8"
            )

        @self.router.post("/api/echo")
        def api_echo_post(request, **params):
            """回显 POST 请求体"""
            # 尝试解析 JSON
            try:
                body_data = json.loads(request.body) if request.body else {}
            except (json.JSONDecodeError, TypeError):
                body_data = {"raw": request.body}

            data = {
                "method": "POST",
                "path": request.path,
                "query_params": request.query_params,
                "headers": dict(request.headers),
                "body": body_data,
            }
            return HTTPResponse(
                body=json.dumps(data, ensure_ascii=False, indent=2).encode(),
                content_type="application/json; charset=utf-8"
            )

        # 参数化路由示例：/users/:user_id
        @self.router.get("/users/:user_id")
        def user_handler(request, user_id=None, **params):
            data = {
                "user_id": user_id,
                "name": f"User {user_id}",
                "email": f"user{user_id}@example.com",
                "path": request.path,
            }
            return HTTPResponse(
                body=json.dumps(data, ensure_ascii=False).encode(),
                content_type="application/json; charset=utf-8"
            )

    def use(self, middleware):
        """注册中间件"""
        self.middlewares.append(middleware)

    def parse_request(self, raw_data):
        """将原始 HTTP 请求字节解析为 HTTPRequest 对象"""
        if not raw_data:
            return None

        try:
            request_text = raw_data.decode("utf-8", errors="replace")
        except Exception:
            return None

        lines = request_text.split("\r\n")
        if not lines or not lines[0]:
            return None

        # 解析请求行: GET /path?key=value HTTP/1.1
        request_line = lines[0].split(" ")
        if len(request_line) < 2:
            return None

        method = request_line[0].upper()
        full_path = request_line[1]

        # 解析 URL 路径和查询参数
        parsed = urlparse(full_path)
        path = parsed.path
        query_params = parse_qs(parsed.query)

        # 解析请求头
        headers = {}
        header_end = 1
        for i in range(1, len(lines)):
            header_end = i
            if lines[i] == "":
                break
            if ":" in lines[i]:
                key, value = lines[i].split(":", 1)
                headers[key.strip()] = value.strip()

        # 获取请求体
        body_start = request_text.find("\r\n\r\n")
        body = ""
        if body_start != -1:
            body = request_text[body_start + 4:]

        return HTTPRequest(
            method=method,
            path=path,
            headers=headers,
            query_params=query_params,
            body=body,
        )

    def serve_static_file(self, path):
        """尝试提供静态文件"""
        # 防止路径穿越攻击
        clean_path = os.path.normpath(path).lstrip("/\\")
        if ".." in clean_path or clean_path.startswith(".."):
            return None

        file_path = os.path.join(self.static_dir, clean_path)

        # 如果路径是目录，尝试 index.html
        if os.path.isdir(file_path):
            file_path = os.path.join(file_path, "index.html")

        if os.path.isfile(file_path):
            content_type, _ = mimetypes.guess_type(file_path)
            if content_type is None:
                content_type = "application/octet-stream"

            with open(file_path, "rb") as f:
                body = f.read()

            return HTTPResponse(
                body=body,
                content_type=content_type,
            )

        return None

    def handle_request(self, raw_data):
        """处理单个 HTTP 请求"""
        request = self.parse_request(raw_data)
        if request is None:
            return HTTPResponse(
                status_code=400,
                body=b"Bad Request",
            )

        # ---- 执行中间件 ----
        for middleware in self.middlewares:
            result = middleware(request)
            if result is not None:
                return result

        # ---- 路由分发 ----
        handler, params = self.router.resolve(request.method, request.path)

        if handler:
            try:
                response = handler(request, **params)
                if isinstance(response, HTTPResponse):
                    return response
                # 如果返回的是字符串或字典，自动转换
                if isinstance(response, str):
                    return HTTPResponse(body=response.encode())
                if isinstance(response, dict):
                    return HTTPResponse(
                        body=json.dumps(response, ensure_ascii=False).encode(),
                        content_type="application/json; charset=utf-8"
                    )
                return HTTPResponse(body=str(response).encode())
            except Exception as e:
                error_data = {"error": str(e), "type": type(e).__name__}
                return HTTPResponse(
                    status_code=500,
                    body=json.dumps(error_data).encode(),
                    content_type="application/json; charset=utf-8"
                )

        # ---- 尝试提供静态文件 ----
        static_response = self.serve_static_file(request.path)
        if static_response:
            return static_response

        # ---- 404 ----
        error_html = f"""
        <!DOCTYPE html>
        <html>
        <head><title>404 Not Found</title>
        <style>
            body {{ font-family: sans-serif; text-align: center; padding: 80px 20px; background: #f9f9f9; }}
            h1 {{ font-size: 72px; color: #e74c3c; margin: 0; }}
            h2 {{ color: #555; }}
            p {{ color: #888; }}
            a {{ color: #3498db; text-decoration: none; }}
        </style>
        </head>
        <body>
            <h1>404</h1>
            <h2>页面未找到</h2>
            <p>路径 <code>{request.path}</code> 不存在。</p>
            <p><a href="/">← 返回首页</a></p>
        </body>
        </html>
        """
        return HTTPResponse(
            status_code=404,
            body=error_html.encode(),
        )

    def client_handler(self, client_socket, address):
        """处理客户端连接"""
        try:
            raw_data = client_socket.recv(65536)
            if not raw_data:
                return

            response = self.handle_request(raw_data)
            client_socket.sendall(response.to_bytes())

        except Exception as e:
            print(f"[!] 处理请求时出错 ({address}): {e}")
            try:
                error_response = HTTPResponse(
                    status_code=500,
                    body=json.dumps({"error": "Internal Server Error"}).encode(),
                    content_type="application/json"
                )
                client_socket.sendall(error_response.to_bytes())
            except Exception:
                pass
        finally:
            try:
                client_socket.close()
            except Exception:
                pass

    def start(self):
        """启动服务器"""
        server_socket = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        server_socket.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        server_socket.bind((self.host, self.port))
        server_socket.listen(128)

        print(f"\n{'='*50}")
        print(f"  🚀 Simple Python Web Server")
        print(f"  {'='*50}")
        print(f"  地址: http://{self.host}:{self.port}")
        print(f"  静态目录: {os.path.abspath(self.static_dir)}")
        print(f"  {'='*50}")
        print(f"  按 Ctrl+C 停止服务器\n")

        try:
            while True:
                client_socket, address = server_socket.accept()
                thread = threading.Thread(
                    target=self.client_handler,
                    args=(client_socket, address),
                    daemon=True
                )
                thread.start()
        except KeyboardInterrupt:
            print("\n[✓] 服务器已停止")
        finally:
            server_socket.close()


# ============================================================
# 自定义路由与中间件示例
# ============================================================

def logging_middleware(request):
    """请求日志中间件"""
    timestamp = datetime.now().strftime("%H:%M:%S")
    query = f"?{urlparse(request.path).query}" if urlparse(request.path).query else ""
    print(f"  [{timestamp}] {request.method:4s} {request.path}{query}")
    return None  # 返回 None 表示继续处理


def cors_middleware(request):
    """CORS 中间件 - 允许跨域访问"""
    return None  # 实际在响应中处理，这里只是示例


# ============================================================
# 主入口
# ============================================================

def main():
    # 创建 www 静态文件目录（如果不存在）
    os.makedirs("www", exist_ok=True)

    # 在 www 目录下创建一个测试文件
    test_html = os.path.join("www", "test.html")
    if not os.path.exists(test_html):
        with open(test_html, "w", encoding="utf-8") as f:
            f.write("""<!DOCTYPE html>
<html>
<head><title>静态文件测试</title>
<style>
    body { font-family: sans-serif; padding: 40px; background: #f0f8ff; }
    h1 { color: #2c3e50; }
    code { background: #eee; padding: 2px 8px; border-radius: 4px; }
</style>
</head>
<body>
    <h1>📄 静态文件测试</h1>
    <p>这个页面来自 <code>www/test.html</code> 静态文件。</p>
    <p><a href="/">← 返回首页</a></p>
</body>
</html>""")

    # 创建服务器实例
    server = SimpleWebServer(
        host="127.0.0.1",
        port=8080,
        static_dir="www"
    )

    # 注册中间件
    server.use(logging_middleware)

    # ---- 添加自定义路由 ----
    @server.router.get("/api/status")
    def status_handler(request, **params):
        """服务器状态信息"""
        import platform
        data = {
            "server": "SimplePythonServer",
            "version": "1.0",
            "status": "running",
            "platform": platform.platform(),
            "python": platform.python_version(),
            "uptime": "just started",
        }
        return data  # 自动转为 JSON 响应

    @server.router.get("/api/message")
    def message_handler(request, **params):
        """支持查询参数 ?name=xxx&lang=zh"""
        name = request.query_params.get("name", ["访客"])[0]
        lang = request.query_params.get("lang", ["zh"])[0]

        greetings = {
            "zh": f"你好，{name}！",
            "en": f"Hello, {name}!",
            "ja": f"こんにちは、{name}！",
            "fr": f"Bonjour, {name}!",
            "de": f"Hallo, {name}!",
            "es": f"¡Hola, {name}!",
        }
        greeting = greetings.get(lang, greetings["zh"])

        return {"greeting": greeting, "language": lang, "name": name}

    # 启动服务器
    server.start()


if __name__ == "__main__":
    main()