# Skill Canvas

> 画布工作流 + Skill 离线进化系统

[![License](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-blue)](https://www.typescriptlang.org/)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D18-green)](https://nodejs.org/)

Skill Canvas 是一个基于 LLM 的 Agent 工作流平台，核心特性包括：

- **画布工作流**：可视化的 Skill 编排与消息流动
- **Skill 离线进化**：自动收集反馈、归因分类、失败诊断、生成 Patch 并验证
- **MCP 集成**：支持 Model Context Protocol 工具扩展
- **Fork/Checkpoint**：从任意检查点创建分支会话
- **流式管道直连**：低延迟的实时输出体验

---

## 📦 技术栈

| 层级 | 技术 |
|------|------|
| 后端运行时 | Node.js ≥18 + TypeScript (strict) |
| 后端框架 | Express 5 + WebSocket (ws) |
| 前端框架 | React 19 + Zustand 5 |
| 画布可视化 | React Flow (@xyflow/react) |
| 代码编辑器 | Monaco Editor |
| 前端构建 | Vite |
| 数据库 | better-sqlite3 |
| LLM SDK | Anthropic SDK + OpenAI SDK |
| MCP | @modelcontextprotocol/sdk |
| 测试 | Node.js 原生测试运行器 |

---

## 🚀 快速开始

### 前置条件

- Node.js ≥ 18.0.0
- npm 或 pnpm

### 安装步骤

```bash
# 克隆项目
git clone <repo-url> skill-canvas
cd skill-canvas

# 安装依赖
npm install

# 构建
npm run build

# 创建环境变量文件（可选）
cp .env.example .env
```

### 启动服务

```bash
# 启动后端服务（默认端口 3000）
npm run server

# 在新终端启动前端（默认端口 5173）
cd web
npm install
npm run dev
```

打开浏览器访问 `http://localhost:5173` 即可使用。

---

## 📁 项目结构

```
skill-canvas/
├── src/                    # 后端源代码
│   ├── server/             # Express + WebSocket 服务器
│   ├── engine/             # 核心引擎（Agent Loop、Skill 加载、工具执行）
│   ├── evolution/          # 进化引擎（反馈收集、归因分类、Patch 生成）
│   ├── skills/             # Skill 实现
│   ├── storage/            # 存储层（SQLite）
│   ├── tools/              # 工具系统
│   ├── mcp/                # MCP 集成
│   ├── fork/               # Fork/Checkpoint 子系统
│   ├── hooks/              # Hook 系统
│   ├── rules/              # Rules 系统
│   ├── context/            # 上下文注入
│   ├── config/             # 配置系统
│   └── types/              # 核心类型定义
├── web/                    # 前端应用
│   ├── src/
│   │   ├── components/     # UI 组件
│   │   ├── store/          # Zustand 状态管理
│   │   └── services/       # 前端服务
│   └── package.json
├── skills/                 # Skill 存储（结构化 markdown）
├── docs/                   # 文档
├── config.json             # 非敏感配置
├── .env.example            # 环境变量模板
└── package.json
```

---

## 🔧 配置

### 配置优先级

```
环境变量 > config.json > 代码默认值
```

### 关键配置项

**服务器** (`config.json`)：
- `server.port` — 服务端口（默认 3000）
- `server.corsOrigin` — CORS 允许源

**LLM** (`config.json`)：
- `llm.provider` — LLM 提供商（anthropic / openai）
- `llm.maxTokens` — 最大 Token 数

**进化** (`config.json`)：
- `evolution.mode` — 进化模式（rule / llm）
- `evolution.learningRate` — 学习率

**敏感配置** (`.env`)：
- `SKILL_CANVAS_API_KEY` — API 认证密钥
- `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` — LLM API 密钥

---

## 🎮 使用

### CLI 命令

```bash
# 运行任务
npx tsx src/cli.ts run "请帮我列出所有 TypeScript 文件"

# 对指定 Skill 运行进化
npx tsx src/cli.ts evolve compression --mode rule

# 对指定 Skill 运行 A/B 测试
npx tsx src/cli.ts test compression --alpha 0.05

# 列出所有 Skill 及版本
npx tsx src/cli.ts list
```

### 核心概念

**Agent Loop** — 系统核心执行单元：
1. 加载最新 Skill 配置
2. 上下文压缩（Compression Skill）
3. System Prompt 组装
4. LLM 调用（流式）
5. 权限检查 + 工具执行
6. 错误恢复（如有错误）
7. 消息后处理
8. 检查停止条件

**Skill 离线进化** — 任务完成后离线执行：
1. 反馈收集（显式 + 隐式信号）
2. 归因分类（skill-changing vs execution-lapse）
3. 失败诊断
4. Patch 生成（规则引擎 / LLM）
5. 验证（回放 held-out 日志）
6. 版本管理（Pareto 剪枝 + 回滚）

---

## 📡 API

### REST API

| 模块 | 路径前缀 | 功能 |
|------|---------|------|
| skills | `/api/skills` | Skill CRUD、扫描、发现 |
| chat | `/api/chat` | 对话管理、消息发送 |
| evolve | `/api/evolve` | 触发进化、查看进化历史 |
| ab-test | `/api/ab-test` | A/B 测试管理 |
| mcp | `/api/mcp` | MCP 服务器连接管理 |
| hooks | `/api/hooks` | Hook 配置管理 |
| rules | `/api/rules` | Rules 配置管理 |

### WebSocket

WebSocket 服务器：`ws://localhost:3000/ws`

主要事件：
- `chat:message` — 客户端发送消息
- `chat:stream` — 服务端推送流式响应
- `evolve:attribution` — 归因分类结果
- `evolve:diagnosis` — 失败诊断结果
- `evolve:patch` — Patch 生成结果

---

## 🧪 测试

```bash
# 运行所有测试
npm test

# 类型检查
npm run typecheck

# ESLint 检查
npm run lint
```

---

## 🤝 贡献

欢迎贡献！请遵循以下步骤：

1. Fork 项目
2. 创建功能分支
3. 编写代码和测试
4. 确保通过 `npm run typecheck` 和 `npm test`
5. 提交 Pull Request

---

## 📄 许可证

MIT License - 详见 [LICENSE](LICENSE)

---

## 📚 文档

- [使用指南](docs/getting-started.md)
- [架构文档](docs/architecture.md)
- [API 文档](docs/api.md)
- [进化理论](docs/evolution-theory.md)
- [MCP 指南](docs/mcp-guide.md)
- [Hooks 指南](docs/hooks-guide.md)
- [Rules 指南](docs/rules-guide.md)
- [检查点指南](docs/checkpoint-guide.md)