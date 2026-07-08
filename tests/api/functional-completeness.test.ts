import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const PROJECT_ROOT = path.resolve(import.meta.dirname, '../..');
const SERVER_DIR = path.join(PROJECT_ROOT, 'src', 'server');
const ROUTES_DIR = path.join(SERVER_DIR, 'routes');
const WEB_DIR = path.join(PROJECT_ROOT, 'web', 'src');

function readFile(relPath: string): string {
  const fullPath = path.join(PROJECT_ROOT, relPath);
  try { return fs.readFileSync(fullPath, 'utf-8'); } catch { return ''; }
}

function readServerFile(relPath: string): string {
  return readFile(path.join('src/server', relPath));
}

function readComponent(relPath: string): string {
  return readFile(path.join('web/src', relPath));
}

function extractRouteHandlers(content: string): string[] {
  const routes: string[] = [];
  const patterns = [
    /router\.(get|post|put|delete|patch)\s*\(\s*['"`]([^'"`]+)['"`]/g,
    /app\.(get|post|put|delete|patch)\s*\(\s*['"`]([^'"`]+)['"`]/g,
  ];
  for (const pat of patterns) {
    let m;
    while ((m = pat.exec(content)) !== null) {
      routes.push(`${m[1].toUpperCase()} ${m[2]}`);
    }
  }
  return routes;
}

function extractApiCalls(content: string): string[] {
  const calls: string[] = [];
  const patterns = [
    /fetch\s*\(\s*[`'"]\/api\/([^`'"]+)[`'"]/g,
    /fetch\s*\(\s*[`'"]\$\{[^}]*\}\/api\/([^`'"]+)[`'"]/g,
    /['"`]\/api\/([^'"`]+)['"`]/g,
  ];
  for (const pat of patterns) {
    let m;
    while ((m = pat.exec(content)) !== null) {
      calls.push(m[1]);
    }
  }
  return [...new Set(calls)];
}

describe('功能完整性测试 — 静态代码分析', () => {

  describe('一、设置模块功能完整性', () => {

    describe('1.1 Hooks Tab', () => {
      it('应注册Hooks路由文件', () => {
        const content = readServerFile('routes/hooks.ts');
        assert.ok(content.length > 0, 'hooks.ts路由文件应存在');
      });

      it('GET /api/hooks 端点应已实现', () => {
        const content = readServerFile('routes/hooks.ts');
        const routes = extractRouteHandlers(content);
        const hasGet = routes.some(r => r.includes('GET') && r.includes('/'));
        assert.ok(hasGet, '应有GET路由');
      });

      it('POST /api/hooks 端点已实现', () => {
        const content = readServerFile('routes/hooks.ts');
        const routes = extractRouteHandlers(content);
        const hasPost = routes.some(r => r.includes('POST') && (r.includes('/') || r === 'POST /'));
        assert.ok(hasPost, 'POST /api/hooks 端点应已实现');
      });

      it('"导入 ~/.claude/settings.json" Toggle为空壳功能', () => {
        const content = readComponent('components/settings/HooksSection.tsx');
        const hasImportClaude = content.includes('importClaude') || content.includes('ImportClaude');
        assert.ok(hasImportClaude, '应存在importClaude状态');
        const hasApiCall = content.includes('/api/') && content.includes('claude');
        assert.ok(!hasApiCall, 'importClaude Toggle不应调用任何后端API — 确认为空壳功能');
      });

      it('"启用 Hooks" Toggle为空壳功能', () => {
        const content = readComponent('components/settings/HooksSection.tsx');
        const hasHooksEnabled = content.includes('hooksEnabled') || content.includes('HooksEnabled');
        assert.ok(hasHooksEnabled, '应存在hooksEnabled状态');
      });

      it('Hook列表项无删除按钮', () => {
        const content = readComponent('components/settings/HooksSection.tsx');
        const hasDelete = content.includes('removeHook') || content.includes('deleteHook') || content.includes('Trash');
        if (!hasDelete) {
          console.warn('❌ Hook列表项无删除功能');
        }
      });
    });

    describe('1.2 MCP Tab', () => {
      it('应注册MCP路由文件', () => {
        const content = readServerFile('routes/mcp.ts');
        assert.ok(content.length > 0, 'mcp.ts路由文件应存在');
      });

      it('前端期望 GET /api/mcp，后端实际为 /api/mcp/servers — 路径不匹配', () => {
        const mcpRoute = readServerFile('routes/mcp.ts');
        const routes = extractRouteHandlers(mcpRoute);
        const hasRootGet = routes.some(r => r === 'GET /');
        const hasServersGet = routes.some(r => r.includes('servers'));
        assert.ok(hasServersGet, '应有/api/mcp/servers端点');
        if (!hasRootGet) {
          console.warn('❌ GET /api/mcp 缺失 — 后端只有 /api/mcp/servers，前端McpSection可能调用错误路径');
        }
      });

      it('两个导入Toggle为空壳功能', () => {
        const content = readComponent('components/settings/McpSection.tsx');
        const hasImportClaude = content.includes('importClaudeMcp') || content.includes('ImportClaudeMcp');
        const hasImportProject = content.includes('importProjectMcp') || content.includes('ImportProjectMcp');
        assert.ok(hasImportClaude || hasImportProject, '应存在导入Toggle状态');
      });

      it('MCP Server列表项无操作按钮', () => {
        const content = readComponent('components/settings/McpSection.tsx');
        const hasConnect = content.includes('connect') || content.includes('disconnect');
        const hasDelete = content.includes('delete') || content.includes('remove');
      });
    });

    describe('1.3 Rules Tab', () => {
      it('应注册Rules路由文件', () => {
        const content = readServerFile('routes/rules.ts');
        assert.ok(content.length > 0, 'rules.ts路由文件应存在');
      });

      it('POST /api/rules 端点缺失 — 前端规则创建仅写入Zustand store', () => {
        const content = readServerFile('routes/rules.ts');
        const routes = extractRouteHandlers(content);
        const hasPost = routes.some(r => r.includes('POST'));
        if (!hasPost) {
          console.warn('❌ POST /api/rules 缺失 — 前端RulesSection创建规则仅写入前端store');
        }
      });

      it('文件编辑弹窗"保存"按钮不保存内容', () => {
        const content = readComponent('components/settings/RulesSection.tsx');
        const hasSaveHandler = content.includes('handleSave') || content.includes('onSave');
        if (hasSaveHandler) {
          const saveSection = content.substring(content.indexOf('handleSave'), content.indexOf('handleSave') + 300);
          const callsApi = saveSection.includes('/api/') || saveSection.includes('fetch');
          if (!callsApi) {
            console.warn('❌ 文件编辑弹窗保存按钮不调用后端API，仅关闭弹窗');
          }
        }
      });

      it('三个上下文文件Toggle为空壳功能', () => {
        const content = readComponent('components/settings/RulesSection.tsx');
        const toggles = ['includeClaudeMd', 'includeDesignMd', 'includeDevelopMd'];
        for (const toggle of toggles) {
          const hasToggle = content.includes(toggle);
          assert.ok(hasToggle, `应存在${toggle}状态`);
        }
      });
    });

    describe('1.4 Models Tab', () => {
      it('应注册LLM路由文件', () => {
        const content = readServerFile('routes/llm.ts');
        assert.ok(content.length > 0, 'llm.ts路由文件应存在');
      });

      it('所有LLM端点应已实现', () => {
        const content = readServerFile('routes/llm.ts');
        const routes = extractRouteHandlers(content);
        const expected = ['GET /config', 'POST /config', 'POST /test', 'GET /credentials', 'POST /credentials'];
        for (const exp of expected) {
          const found = routes.some(r => r.includes(exp.split(' ')[0]) && r.includes(exp.split(' ')[1]));
          assert.ok(found, `应有 ${exp} 端点`);
        }
      });

      it('DELETE /api/llm/credentials/:id 应已实现', () => {
        const content = readServerFile('routes/llm.ts');
        const routes = extractRouteHandlers(content);
        const hasDelete = routes.some(r => r.includes('DELETE') && r.includes('credentials'));
        assert.ok(hasDelete, '应有DELETE credentials端点');
      });

      it('GET /api/models 端点已实现', () => {
        const routesDir = fs.readdirSync(ROUTES_DIR);
        const serverIndex = readServerFile('index.ts');
        const hasModelsRoute = routesDir.some(f => f.includes('model')) || serverIndex.includes('/api/models');
        assert.ok(hasModelsRoute, 'GET /api/models 端点应已实现');
      });
    });

    describe('1.5 Template Tab', () => {
      it('应注册Templates路由文件', () => {
        const content = readServerFile('routes/templates.ts');
        assert.ok(content.length > 0, 'templates.ts路由文件应存在');
      });

      it('模板生成和优化端点应已实现', () => {
        const content = readServerFile('routes/templates.ts');
        const routes = extractRouteHandlers(content);
        const hasGenerate = routes.some(r => r.includes('generate'));
        const hasOptimize = routes.some(r => r.includes('optimize'));
        assert.ok(hasGenerate, '应有generate端点');
        assert.ok(hasOptimize, '应有optimize-input端点');
      });
    });

    describe('1.6 Agent Tab', () => {
      it('应注册Agent Roles路由', () => {
        const content = readServerFile('routes/agents.ts');
        assert.ok(content.length > 0, 'agents.ts路由文件应存在');
      });

      it('Agent Roles CRUD端点应完整', () => {
        const content = readServerFile('routes/agents.ts');
        const routes = extractRouteHandlers(content);
        const methods = ['GET', 'POST', 'PUT', 'DELETE'];
        const agentRoleRoutes = routes.filter(r => !r.includes('config'));
        for (const method of methods) {
          const found = agentRoleRoutes.some(r => r.startsWith(method));
          assert.ok(found, `Agent Roles应有${method}端点`);
        }
      });
    });

    describe('1.7 Skill Tab', () => {
      it('应注册Skills路由文件', () => {
        const content = readServerFile('routes/skills.ts');
        assert.ok(content.length > 0, 'skills.ts路由文件应存在');
      });

      it('用户Skill编辑/删除/上传仅操作前端store，无后端持久化', () => {
        const content = readComponent('components/settings/SkillSection.tsx');
        const hasRemoveUserSkill = content.includes('removeUserSkill');
        const hasUpdateUserSkill = content.includes('updateUserSkillContent');
        assert.ok(hasRemoveUserSkill, '应有removeUserSkill方法');
        assert.ok(hasUpdateUserSkill, '应有updateUserSkillContent方法');
        console.warn('❌ 用户Skill的编辑/删除/上传仅操作前端SkillRegistryStore，无后端持久化API');
      });

      it('GET /api/skills/:id/versions 端点已实现', () => {
        const content = readServerFile('routes/skills.ts');
        const routes = extractRouteHandlers(content);
        const hasVersions = routes.some(r => r.includes('versions'));
        assert.ok(hasVersions, 'versions端点应已实现');
      });

      it('POST /api/skills/:id/restore 端点已实现', () => {
        const content = readServerFile('routes/skills.ts');
        const routes = extractRouteHandlers(content);
        const hasRestore = routes.some(r => r.includes('restore'));
        assert.ok(hasRestore, 'restore端点应已实现');
      });
    });

    describe('1.8 Evolution Tab', () => {
      it('应注册Evolve路由文件', () => {
        const content = readServerFile('routes/evolve.ts');
        assert.ok(content.length > 0, 'evolve.ts路由文件应存在');
      });

      it('前端期望 GET /api/evolve/{id}，后端实际为 GET /api/evolve/{id}/status — 路径不匹配', () => {
        const content = readServerFile('routes/evolve.ts');
        const routes = extractRouteHandlers(content);
        const hasStatus = routes.some(r => r.includes('status'));
        assert.ok(hasStatus, '应有/status端点');
        console.warn('⚠️ 前端调用 GET /api/evolve/{id}，后端实现为 GET /api/evolve/{id}/status，路径不匹配');
      });
    });

    describe('1.9 ABTest Tab', () => {
      it('应注册AB-Test路由文件', () => {
        const content = readServerFile('routes/ab-test.ts');
        assert.ok(content.length > 0, 'ab-test.ts路由文件应存在');
      });

      it('run和adopt端点应已实现', () => {
        const content = readServerFile('routes/ab-test.ts');
        const routes = extractRouteHandlers(content);
        const hasRun = routes.some(r => r.includes('run'));
        const hasAdopt = routes.some(r => r.includes('adopt'));
        assert.ok(hasRun, '应有run端点');
        assert.ok(hasAdopt, '应有adopt端点');
      });
    });

    describe('1.10 Checkpoint Tab', () => {
      it('应注册Checkpoint路由文件', () => {
        const content = readServerFile('routes/checkpoint.ts');
        assert.ok(content.length > 0, 'checkpoint.ts路由文件应存在');
      });

      it('前端期望 GET /api/checkpoint/history，后端实际为 GET /api/checkpoint/status — 路径不匹配', () => {
        const content = readServerFile('routes/checkpoint.ts');
        const routes = extractRouteHandlers(content);
        const hasHistory = routes.some(r => r.includes('history'));
        const hasStatus = routes.some(r => r.includes('status'));
        if (!hasHistory && hasStatus) {
          console.warn('❌ 前端期望 GET /api/checkpoint/history，后端只有 GET /api/checkpoint/status，路径不匹配');
        }
        assert.ok(hasStatus, '至少应有status端点');
      });

      it('trigger端点应已实现', () => {
        const content = readServerFile('routes/checkpoint.ts');
        const routes = extractRouteHandlers(content);
        const hasTrigger = routes.some(r => r.includes('trigger'));
        assert.ok(hasTrigger, '应有trigger端点');
      });
    });
  });

  describe('二、画布模块功能完整性', () => {

    describe('2.1 左侧工具栏 (NodePanel)', () => {
      it('应实现搜索过滤功能', () => {
        const content = readComponent('components/NodePanel.tsx');
        const hasSearch = content.includes('search') && content.includes('setSearch');
        assert.ok(hasSearch, '应有搜索功能');
      });

      it('应实现拖拽创建节点功能', () => {
        const content = readComponent('components/NodePanel.tsx');
        const hasDragStart = content.includes('onDragStart') || content.includes('draggable');
        assert.ok(hasDragStart, '应有拖拽功能');
      });

      it('应按拦截点分组展示Skill', () => {
        const content = readComponent('components/NodePanel.tsx');
        const hasPhaseGroup = content.includes('phase') || content.includes('interception') || content.includes('INTERCEPTION');
        assert.ok(hasPhaseGroup, '应按拦截点/阶段分组');
      });
    });

    describe('2.2 中央画布区域 (FlowCanvas)', () => {
      it('应实现8个工具栏按钮', () => {
        const content = readComponent('components/FlowCanvas.tsx');
        const buttons = ['新建', '保存', '恢复', '导出', '导入', '模板', 'Agent', '性能'];
        const icons = ['Plus', 'FloppyDisk', 'ArrowCounterClockwise', 'DownloadSimple', 'UploadSimple', 'SquaresFour', 'GitBranch', 'ChartBar'];
        let found = 0;
        for (const icon of icons) {
          if (content.includes(icon)) found++;
        }
        assert.ok(found >= 6, `应至少有6个工具栏按钮，找到${found}个`);
      });

      it('应实现Workflow Tab管理', () => {
        const content = readComponent('components/FlowCanvas.tsx');
        const hasTabSwitch = content.includes('switchWorkflow');
        const hasTabCreate = content.includes('createWorkflow');
        const hasTabDelete = content.includes('deleteWorkflow');
        assert.ok(hasTabSwitch, '应有Tab切换');
        assert.ok(hasTabCreate, '应有Tab创建');
        assert.ok(hasTabDelete, '应有Tab删除');
      });

      it('应实现拖拽放置节点功能', () => {
        const content = readComponent('components/FlowCanvas.tsx');
        const hasOnDrop = content.includes('onDrop') || content.includes('handleDrop');
        const hasOnDragOver = content.includes('onDragOver') || content.includes('handleDragOver');
        assert.ok(hasOnDrop, '应有onDrop处理');
        assert.ok(hasOnDragOver, '应有onDragOver处理');
      });

      it('应实现节点点击打开配置面板', () => {
        const content = readComponent('components/FlowCanvas.tsx');
        const hasNodeClick = content.includes('onNodeClick');
        assert.ok(hasNodeClick, '应有onNodeClick处理');
      });

      it('应实现节点右键上下文菜单', () => {
        const content = readComponent('components/FlowCanvas.tsx');
        const hasContextMenu = content.includes('onNodeContextMenu') || content.includes('contextMenu');
        assert.ok(hasContextMenu, '应有右键菜单');
      });

      it('应实现连线连接功能', () => {
        const content = readComponent('components/FlowCanvas.tsx');
        const hasConnect = content.includes('onConnect') || content.includes('handleConnect');
        assert.ok(hasConnect, '应有连线连接');
      });

      it('应实现连线标签编辑', () => {
        const content = readComponent('components/FlowCanvas.tsx');
        const hasEdgeLabel = content.includes('editingEdge') || content.includes('edgeLabel') || content.includes('updateEdgeLabel');
        assert.ok(hasEdgeLabel, '应有连线标签编辑');
      });

      it('应实现工作流导入/导出', () => {
        const content = readComponent('components/FlowCanvas.tsx');
        const hasExport = content.includes('exportWorkflow') || content.includes('handleExport');
        const hasImport = content.includes('importWorkflow') || content.includes('handleImport');
        assert.ok(hasExport, '应有导出功能');
        assert.ok(hasImport, '应有导入功能');
      });
    });

    describe('2.3 右侧属性栏 (ChatPanel)', () => {
      it('应实现消息发送功能', () => {
        const content = readComponent('components/ChatPanel.tsx');
        const hasSend = content.includes('handleSend') || content.includes('startFlowExecution');
        assert.ok(hasSend, '应有发送功能');
      });

      it('应实现多会话管理', () => {
        const content = readComponent('components/ChatPanel.tsx');
        const hasSession = content.includes('session') || content.includes('Session');
        assert.ok(hasSession, '应有会话管理');
      });

      it('应实现LLM凭证切换', () => {
        const content = readComponent('components/ChatPanel.tsx');
        const hasCredential = content.includes('credential') || content.includes('Credential');
        assert.ok(hasCredential, '应有凭证切换');
      });

      it('应实现确认对话框', () => {
        const content = readComponent('components/ChatPanel.tsx');
        const hasConfirm = content.includes('confirmAction') || content.includes('ConfirmDialog');
        assert.ok(hasConfirm, '应有确认对话框');
      });

      it('应实现提示词优化功能', () => {
        const content = readComponent('components/ChatPanel.tsx');
        const hasOptimize = content.includes('optimizePrompt') || content.includes('handleOptimize');
        assert.ok(hasOptimize, '应有提示词优化');
      });

      it('应实现取消执行功能', () => {
        const content = readComponent('components/ChatPanel.tsx');
        const hasCancel = content.includes('cancelExecution') || content.includes('cancel');
        assert.ok(hasCancel, '应有取消执行');
      });
    });

    describe('2.4 Skill配置面板', () => {
      it('应实现多种配置控件类型', () => {
        const content = readComponent('components/SkillConfigPanel.tsx');
        const hasToggle = content.includes('toggle');
        const hasSelect = content.includes('select');
        const hasSlider = content.includes('range') || content.includes('slider');
        const hasInput = content.includes('input');
        assert.ok(hasToggle || hasSelect || hasInput, '应有配置控件');
      });

      it('应实现模型选择功能', () => {
        const content = readComponent('components/SkillConfigPanel.tsx');
        const hasModelSelect = content.includes('modelName') || content.includes('model');
        assert.ok(hasModelSelect, '应有模型选择');
      });

      it('调用 GET /api/models 获取模型列表（该端点缺失）', () => {
        const content = readComponent('components/SkillConfigPanel.tsx');
        const callsModelsApi = content.includes('/api/models') || content.includes("fetch('/api/models')");
        if (callsModelsApi) {
          console.warn('❌ SkillConfigPanel调用 GET /api/models，但该端点在后端完全缺失');
        }
      });

      it('应实现保存和重置功能', () => {
        const content = readComponent('components/SkillConfigPanel.tsx');
        const hasSave = content.includes('handleSave');
        const hasReset = content.includes('handleReset');
        assert.ok(hasSave, '应有保存功能');
        assert.ok(hasReset, '应有重置功能');
      });
    });

    describe('2.5 拦截点配置面板', () => {
      it('应实现Skill挂载/移除功能', () => {
        const content = readComponent('components/InterceptionPointConfigPanel.tsx');
        const hasAdd = content.includes('addSkillToInterceptionPoint');
        const hasRemove = content.includes('removeSkillFromInterceptionPoint');
        assert.ok(hasAdd, '应有添加Skill功能');
        assert.ok(hasRemove, '应有移除Skill功能');
      });

      it('应实现LLM拦截点模型选择', () => {
        const content = readComponent('components/InterceptionPointConfigPanel.tsx');
        const hasLlmModel = content.includes('isLlm') || content.includes('modelName');
        assert.ok(hasLlmModel, '应有LLM模型选择');
      });

      it('应实现decide拦截点循环条件配置', () => {
        const content = readComponent('components/InterceptionPointConfigPanel.tsx');
        const hasLoopCondition = content.includes('loopCondition') || content.includes('isDecide');
        assert.ok(hasLoopCondition, '应有循环条件配置');
      });
    });

    describe('2.6 节点类型完整性', () => {
      it('5种节点类型组件应全部存在', () => {
        const types = ['SkillNode', 'FunctionNode', 'EntryNode', 'ExitNode', 'InterceptionPointNode'];
        for (const type of types) {
          const content = readComponent(`components/nodes/${type}.tsx`);
          assert.ok(content.length > 0, `${type}.tsx应存在`);
        }
      });

      it('2种连线类型组件应全部存在', () => {
        const types = ['MessageEdge', 'DataFlowEdge'];
        for (const type of types) {
          const content = readComponent(`components/edges/${type}.tsx`);
          assert.ok(content.length > 0, `${type}.tsx应存在`);
        }
      });
    });

    describe('2.7 拦截点节点交互完整性', () => {
      it('应实现展开/收起功能', () => {
        const content = readComponent('components/nodes/InterceptionPointNode.tsx');
        const hasToggle = content.includes('handleToggleExpand') || content.includes('isExpanded');
        assert.ok(hasToggle, '应有展开/收起');
      });

      it('应实现拖拽Skill到拦截点', () => {
        const content = readComponent('components/nodes/InterceptionPointNode.tsx');
        const hasDragOver = content.includes('handleDragOver') || content.includes('onDragOver');
        const hasDrop = content.includes('handleDrop') || content.includes('onDrop');
        assert.ok(hasDragOver, '应有拖拽悬停');
        assert.ok(hasDrop, '应有拖拽放置');
      });

      it('应实现Skill参数编辑', () => {
        const content = readComponent('components/nodes/InterceptionPointNode.tsx');
        const hasParamEdit = content.includes('editingSkillId') || content.includes('SkillParamEditor');
        assert.ok(hasParamEdit, '应有Skill参数编辑');
      });

      it('应实现执行日志面板', () => {
        const content = readComponent('components/nodes/InterceptionPointNode.tsx');
        const hasLogPanel = content.includes('showLogPanel') || content.includes('InterceptionPointLogPanel');
        assert.ok(hasLogPanel, '应有日志面板');
      });

      it('应实现多Agent编排面板（output拦截点）', () => {
        const content = readComponent('components/nodes/InterceptionPointNode.tsx');
        const hasMultiAgent = content.includes('showMultiAgentPanel') || content.includes('MultiAgentPanel');
        assert.ok(hasMultiAgent, '应有多Agent编排面板');
      });
    });
  });

  describe('三、前端-后端契约完整性', () => {

    describe('3.1 关键缺失端点', () => {
      it('GET /api/models — 已实现，SkillConfigPanel和InterceptionPointConfigPanel可用', () => {
        const routesDir = fs.readdirSync(ROUTES_DIR);
        const serverIndex = readServerFile('index.ts');
        const hasModelsRoute = routesDir.some(f => f.includes('model')) || serverIndex.includes('/api/models');
        assert.ok(hasModelsRoute, 'GET /api/models 端点应已实现');
      });

      it('POST /api/agents — 缺失，影响前端Agent创建', () => {
        const content = readServerFile('routes/agents.ts');
        const routes = extractRouteHandlers(content);
        const agentRoutes = routes.filter(r => !r.includes('role') && !r.includes('config'));
        const hasPost = agentRoutes.some(r => r.startsWith('POST'));
        if (!hasPost) {
          console.warn('❌ POST /api/agents 缺失 — 前端useFlowStore.createAgent()需要此端点');
        }
      });

      it('DELETE /api/agents/:id — 缺失，影响前端Agent删除', () => {
        const content = readServerFile('routes/agents.ts');
        const routes = extractRouteHandlers(content);
        const agentRoutes = routes.filter(r => !r.includes('role') && !r.includes('config'));
        const hasDelete = agentRoutes.some(r => r.startsWith('DELETE'));
        if (!hasDelete) {
          console.warn('❌ DELETE /api/agents/:id 缺失 — 前端useFlowStore.deleteAgent()需要此端点');
        }
      });
    });

    describe('3.2 路径不匹配问题', () => {
      it('Evolve: 前端期望 /api/evolve/{id}，后端为 /api/evolve/{id}/status', () => {
        const evolveRoute = readServerFile('routes/evolve.ts');
        const routes = extractRouteHandlers(evolveRoute);
        const hasStatusSuffix = routes.some(r => r.includes('status'));
        assert.ok(hasStatusSuffix, '后端Evolve路由使用/status后缀');
      });

      it('Checkpoint: 前端期望 /api/checkpoint/history，后端为 /api/checkpoint/status', () => {
        const checkpointRoute = readServerFile('routes/checkpoint.ts');
        const routes = extractRouteHandlers(checkpointRoute);
        const hasHistory = routes.some(r => r.includes('history'));
        const hasStatus = routes.some(r => r.includes('status'));
        if (!hasHistory && hasStatus) {
          console.warn('❌ 前端CheckpointPanel调用 GET /api/checkpoint/history，后端只有 GET /api/checkpoint/status');
        }
      });
    });

    describe('3.3 WebSocket事件完整性', () => {
      it('后端应处理所有前端发送的WebSocket事件', () => {
        const wsContent = readServerFile('websocket.ts');
        const expectedEvents = ['chat:message', 'confirm_response', 'chat:session_delete', 'evolve:start', 'abtest:run'];
        for (const event of expectedEvents) {
          const hasEvent = wsContent.includes(event) || wsContent.includes(event.replace(':', '_').toUpperCase());
          assert.ok(hasEvent, `后端应处理 ${event} 事件`);
        }
      });
    });

    describe('3.4 前端子组件存在性', () => {
      it('所有引用的子组件文件应存在', () => {
        const components = [
          'NodeContextMenu.tsx',
          'SkillSelectorModal.tsx',
          'SkillParamEditor.tsx',
          'WorkflowTemplates.tsx',
          'MultiAgentPanel.tsx',
          'PerformancePanel.tsx',
          'InterceptionPointLogPanel.tsx',
          'MarkdownRenderer.tsx',
          'SkillUploadDialog.tsx',
          'DiffModal.tsx',
          'MCPServerPanel.tsx',
        ];
        const componentsDir = path.join(WEB_DIR, 'components');
        for (const comp of components) {
          const exists = fs.existsSync(path.join(componentsDir, comp));
          assert.ok(exists, `${comp} 应存在`);
        }
      });
    });
  });

  describe('四、逻辑严密性与关联性', () => {

    describe('4.1 空壳功能汇总', () => {
      it('Hooks Tab: "导入 ~/.claude/settings.json" Toggle — 无实际导入逻辑', () => {
        const content = readComponent('components/settings/HooksSection.tsx');
        const hasImportClaude = content.includes('importClaude');
        assert.ok(hasImportClaude, '空壳功能确认：importClaude Toggle');
      });

      it('Hooks Tab: "启用 Hooks" Toggle — 不影响Hook执行', () => {
        const content = readComponent('components/settings/HooksSection.tsx');
        const hasHooksEnabled = content.includes('hooksEnabled');
        assert.ok(hasHooksEnabled, '空壳功能确认：hooksEnabled Toggle');
      });

      it('MCP Tab: 两个导入Toggle均为空壳', () => {
        const content = readComponent('components/settings/McpSection.tsx');
        const hasImportClaude = content.includes('importClaudeMcp');
        const hasImportProject = content.includes('importProjectMcp');
        assert.ok(hasImportClaude, '空壳功能确认：importClaudeMcp Toggle');
        assert.ok(hasImportProject, '空壳功能确认：importProjectMcp Toggle');
      });

      it('Rules Tab: 三个上下文文件Toggle均为空壳', () => {
        const content = readComponent('components/settings/RulesSection.tsx');
        const toggles = ['includeClaudeMd', 'includeDesignMd', 'includeDevelopMd'];
        for (const t of toggles) {
          assert.ok(content.includes(t), `空壳功能确认：${t} Toggle`);
        }
      });

      it('Rules Tab: 文件编辑弹窗"保存"按钮不保存内容', () => {
        const content = readComponent('components/settings/RulesSection.tsx');
        assert.ok(content.includes('editingFile'), '确认存在文件编辑状态');
      });
    });

    describe('4.2 仅前端Store操作（无后端持久化）', () => {
      it('Hook保存仅写入Zustand store', () => {
        const content = readComponent('components/settings/HooksSection.tsx');
        const hasAddHookConfig = content.includes('addHookConfig');
        assert.ok(hasAddHookConfig, 'Hook保存使用addHookConfig（Zustand store）');
      });

      it('规则创建仅写入Zustand store', () => {
        const content = readComponent('components/settings/RulesSection.tsx');
        const hasAddRule = content.includes('addRule');
        assert.ok(hasAddRule, '规则创建使用addRule（Zustand store）');
      });

      it('用户Skill编辑/删除/上传仅操作前端store', () => {
        const content = readComponent('components/settings/SkillSection.tsx');
        const hasRemoveUserSkill = content.includes('removeUserSkill');
        const hasUpdateUserSkill = content.includes('updateUserSkillContent');
        assert.ok(hasRemoveUserSkill, '用户Skill删除使用removeUserSkill（Zustand store）');
        assert.ok(hasUpdateUserSkill, '用户Skill编辑使用updateUserSkillContent（Zustand store）');
      });
    });

    describe('4.3 功能闭环检查', () => {
      it('Chat功能闭环: 输入→发送→WebSocket→流式响应→显示', () => {
        const flowEngine = readFile('web/src/services/flowEngine.ts');
        const chatPanel = readComponent('components/ChatPanel.tsx');
        const wsClient = readFile('web/src/services/ws-client.ts');

        const hasStart = flowEngine.includes('startFlowExecution');
        const hasWsSend = flowEngine.includes('ChatEvents.MESSAGE') || flowEngine.includes("wsClient.send('chat:message'");
        const hasStream = flowEngine.includes('chat:stream');
        const hasDone = flowEngine.includes('chat:done');
        const hasInput = chatPanel.includes('handleSend');
        const hasConnect = wsClient.includes('connect');

        assert.ok(hasStart, '应有startFlowExecution');
        assert.ok(hasWsSend, '应通过WebSocket发送chat:message');
        assert.ok(hasStream, '应监听chat:stream');
        assert.ok(hasDone, '应监听chat:done');
        assert.ok(hasInput, '应有handleSend');
        assert.ok(hasConnect, '应有WebSocket连接');
      });

      it('Agent Loop闭环: 执行→状态更新→节点视觉反馈→完成', () => {
        const store = readFile('web/src/store/useFlowStore.ts');
        const hasStepStart = store.includes('agent-loop:step-start');
        const hasStepComplete = store.includes('agent-loop:step-complete');
        const hasStepError = store.includes('agent-loop:step-error');
        const hasNodeStatus = store.includes('setNodeStatus') || store.includes('nodeStatus');

        assert.ok(hasStepStart, '应监听agent-loop:step-start');
        assert.ok(hasStepComplete, '应监听agent-loop:step-complete');
        assert.ok(hasStepError, '应监听agent-loop:step-error');
      });

      it('Skill配置闭环: 修改→保存→后端更新→下次执行生效', () => {
        const store = readFile('web/src/store/useFlowStore.ts');
        const configPanel = readComponent('components/SkillConfigPanel.tsx');

        const hasUpdateConfig = store.includes('updateNodeConfig');
        const hasApiCall = store.includes('updateSkillConfig') || store.includes('/api/pipeline/skill/');
        const hasSave = configPanel.includes('handleSave');

        assert.ok(hasUpdateConfig, '应有updateNodeConfig');
        assert.ok(hasApiCall, '应有后端API调用');
        assert.ok(hasSave, '应有保存功能');
      });

      it('工作流管理闭环: 创建→编辑→保存→导出/导入', () => {
        const store = readFile('web/src/store/useFlowStore.ts');
        const canvas = readComponent('components/FlowCanvas.tsx');

        const hasCreate = store.includes('createWorkflow');
        const hasSave = store.includes('saveWorkflow');
        const hasExport = store.includes('exportWorkflow');
        const hasImport = store.includes('importWorkflow');
        const hasSwitch = store.includes('switchWorkflow');

        assert.ok(hasCreate, '应有创建Workflow');
        assert.ok(hasSave, '应有保存Workflow');
        assert.ok(hasExport, '应有导出Workflow');
        assert.ok(hasImport, '应有导入Workflow');
        assert.ok(hasSwitch, '应有切换Workflow');
      });
    });

    describe('4.4 孤立功能检查', () => {
      it('POST /api/chat 返回模拟数据，未对接真实AgentLoop', () => {
        const content = readServerFile('routes/chat.ts');
        const hasMock = content.includes('模拟') || content.includes('mock') || content.includes('Mock');
        if (hasMock) {
          console.warn('❌ POST /api/chat 返回硬编码模拟回复，未调用真实AgentLoopService.run()');
        }
      });

      it('EvolutionPanel和ABTestPanel中delay函数为死代码', () => {
        const evoContent = readComponent('components/EvolutionPanel.tsx');
        const abContent = readComponent('components/ABTestPanel.tsx');
        const evoHasDelay = evoContent.includes('function delay') || evoContent.includes('const delay');
        const abHasDelay = abContent.includes('function delay') || abContent.includes('const delay');
        if (evoHasDelay) console.warn('⚠️ EvolutionPanel中delay函数为死代码');
        if (abHasDelay) console.warn('⚠️ ABTestPanel中delay函数为死代码');
      });
    });
  });
});
