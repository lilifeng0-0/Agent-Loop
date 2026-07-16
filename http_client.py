"""
简单的 HTTP 请求封装
====================
支持 GET / POST / PUT / DELETE 方法，自动处理 JSON，
统一返回结构，内置超时和异常处理。
"""

import json
import urllib.request
import urllib.error
import urllib.parse
from typing import Optional, Any, Dict


class HTTPResponse:
    """统一的 HTTP 响应对象"""

    def __init__(self, status: int, body: str, headers: Dict[str, str]):
        self.status = status
        self.body = body
        self.headers = headers
        self._json_data = None

    @property
    def ok(self) -> bool:
        """请求是否成功（2xx）"""
        return 200 <= self.status < 300

    def json(self) -> Any:
        """将响应体解析为 JSON"""
        if self._json_data is None:
            self._json_data = json.loads(self.body)
        return self._json_data

    def text(self) -> str:
        return self.body

    def __repr__(self) -> str:
        return f"<HTTPResponse {self.status} [{len(self.body)} bytes]>"


class HTTPClient:
    """HTTP 客户端封装"""

    def __init__(self, base_url: str = "", timeout: int = 30, headers: Optional[Dict[str, str]] = None):
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout
        self.headers = {
            "User-Agent": "HTTPClient/1.0",
            "Accept": "*/*",
            **(headers or {}),
        }

    def _build_url(self, path: str) -> str:
        if self.base_url:
            return f"{self.base_url}/{path.lstrip('/')}"
        return path

    def _build_headers(self, extra_headers: Optional[Dict[str, str]] = None) -> Dict[str, str]:
        h = dict(self.headers)
        if extra_headers:
            h.update(extra_headers)
        return h

    def _request(
        self,
        method: str,
        path: str,
        params: Optional[Dict[str, Any]] = None,
        data: Any = None,
        json_data: Any = None,
        headers: Optional[Dict[str, str]] = None,
    ) -> HTTPResponse:
        url = self._build_url(path)

        # 拼接 URL 查询参数
        if params:
            url += "?" + urllib.parse.urlencode(params, doseq=True)

        req_headers = self._build_headers(headers)

        # 序列化请求体
        body = None
        if json_data is not None:
            body = json.dumps(json_data, ensure_ascii=False).encode("utf-8")
            req_headers.setdefault("Content-Type", "application/json; charset=utf-8")
        elif data is not None:
            if isinstance(data, dict):
                body = urllib.parse.urlencode(data).encode("utf-8")
                req_headers.setdefault("Content-Type", "application/x-www-form-urlencoded")
            else:
                body = data.encode("utf-8") if isinstance(data, str) else data

        try:
            req = urllib.request.Request(
                url,
                data=body,
                headers=req_headers,
                method=method,
            )
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                status = resp.status
                resp_headers = dict(resp.headers)
                resp_body = resp.read().decode("utf-8")
                return HTTPResponse(status, resp_body, resp_headers)

        except urllib.error.HTTPError as e:
            # HTTP 错误（4xx、5xx）也返回统一结构
            status = e.code
            resp_headers = dict(e.headers)
            resp_body = e.read().decode("utf-8", errors="replace")
            return HTTPResponse(status, resp_body, resp_headers)

        except urllib.error.URLError as e:
            # 网络错误（DNS、连接拒绝等）
            raise ConnectionError(f"网络请求失败: {e.reason}")

        except TimeoutError:
            raise TimeoutError(f"请求超时（{self.timeout}s）")

    # ---- 便捷方法 ----

    def get(self, path: str, params: Optional[Dict[str, Any]] = None, **kwargs) -> HTTPResponse:
        """发送 GET 请求"""
        return self._request("GET", path, params=params, **kwargs)

    def post(self, path: str, data: Any = None, json_data: Any = None, **kwargs) -> HTTPResponse:
        """发送 POST 请求"""
        return self._request("POST", path, data=data, json_data=json_data, **kwargs)

    def put(self, path: str, data: Any = None, json_data: Any = None, **kwargs) -> HTTPResponse:
        """发送 PUT 请求"""
        return self._request("PUT", path, data=data, json_data=json_data, **kwargs)

    def delete(self, path: str, **kwargs) -> HTTPResponse:
        """发送 DELETE 请求"""
        return self._request("DELETE", path, **kwargs)

    def patch(self, path: str, data: Any = None, json_data: Any = None, **kwargs) -> HTTPResponse:
        """发送 PATCH 请求"""
        return self._request("PATCH", path, data=data, json_data=json_data, **kwargs)


# ---- 使用示例 ----
if __name__ == "__main__":
    client = HTTPClient(base_url="https://httpbin.org", timeout=10)

    # GET 请求
    resp = client.get("/get", params={"name": "alice", "age": 30})
    print(f"[GET] status={resp.status}, body={resp.json()}")

    # POST JSON
    resp = client.post("/post", json_data={"key": "value"})
    print(f"[POST] status={resp.status}, ok={resp.ok}")

    # POST 表单
    resp = client.post("/post", data={"username": "admin", "password": "123456"})
    print(f"[POST Form] status={resp.status}")

    # PUT
    resp = client.put("/put", json_data={"id": 1, "name": "updated"})
    print(f"[PUT] status={resp.status}")

    # DELETE
    resp = client.delete("/delete")
    print(f"[DELETE] status={resp.status}")