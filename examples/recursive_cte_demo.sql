-- ============================================================
-- 递归 CTE (Common Table Expression) 查询示例
-- 演示场景：组织架构树 和 分类层级树
-- ============================================================

-- 1. 创建示例表：组织架构（员工-经理关系）
CREATE TABLE IF NOT EXISTS employees (
    id        INT PRIMARY KEY,
    name      VARCHAR(50) NOT NULL,
    manager_id INT REFERENCES employees(id),  -- 上级经理ID，CEO为NULL
    role      VARCHAR(50),
    salary    DECIMAL(10,2)
);

-- 插入示例数据（树形结构）
INSERT INTO employees (id, name, manager_id, role, salary) VALUES
    (1,  '张三', NULL,   'CEO',         50000),
    (2,  '李四', 1,      'CTO',         40000),
    (3,  '王五', 1,      'CFO',         38000),
    (4,  '赵六', 2,      '技术总监',     30000),
    (5,  '孙七', 2,      '架构师',       28000),
    (6,  '周八', 3,      '财务经理',     25000),
    (7,  '吴九', 4,      '高级工程师',   20000),
    (8,  '郑十', 4,      '中级工程师',   15000),
    (9,  '冯一', 5,      '高级工程师',   18000),
    (10, '陈二', 6,      '会计',         12000),
    (11, '褚三', 7,      '初级工程师',   10000)
ON CONFLICT (id) DO NOTHING;

-- ============================================================
-- 示例 1：基础递归 - 查询员工的组织汇报链（从上到下）
-- ============================================================
WITH RECURSIVE org_tree AS (
    -- 锚点成员：CEO（顶级节点）
    SELECT
        id,
        name,
        manager_id,
        role,
        salary,
        0 AS level,                    -- 层级深度
        name AS path                   -- 路径字符串
    FROM employees
    WHERE manager_id IS NULL

    UNION ALL

    -- 递归成员：查找每个经理的下属
    SELECT
        e.id,
        e.name,
        e.manager_id,
        e.role,
        e.salary,
        t.level + 1,                   -- 层级递增
        t.path || ' -> ' || e.name     -- 拼接路径
    FROM employees e
    JOIN org_tree t ON e.manager_id = t.id
)
SELECT * FROM org_tree
ORDER BY level, id;

-- ============================================================
-- 示例 2：反向递归 - 查询某个员工的向上汇报链（从下到上）
-- ============================================================
WITH RECURSIVE report_chain AS (
    -- 锚点：从指定员工开始
    SELECT
        id,
        name,
        manager_id,
        role,
        salary,
        0 AS level,
        name AS chain
    FROM employees
    WHERE id = 11  -- 褚三（初级工程师）

    UNION ALL

    -- 递归：找上级经理
    SELECT
        e.id,
        e.name,
        e.manager_id,
        e.role,
        e.salary,
        r.level + 1,
        r.chain || ' <- ' || e.name
    FROM employees e
    JOIN report_chain r ON e.id = r.manager_id
)
SELECT * FROM report_chain
ORDER BY level DESC;

-- ============================================================
-- 示例 3：聚合递归 - 计算每个经理管理的团队总人数和总薪资
-- ============================================================
WITH RECURSIVE team_tree AS (
    -- 锚点：所有员工
    SELECT
        id,
        manager_id,
        1 AS team_size,          -- 自己算一个人
        salary AS team_salary
    FROM employees

    UNION ALL

    -- 递归：将下属的统计汇总到经理
    SELECT
        e.id,
        e.manager_id,
        t.team_size,
        t.team_salary
    FROM employees e
    JOIN team_tree t ON e.id = t.manager_id
)
SELECT
    e.id,
    e.name,
    e.role,
    COALESCE(SUM(t.team_size), 0) AS total_team_size,
    COALESCE(SUM(t.team_salary), 0) AS total_team_salary
FROM employees e
LEFT JOIN team_tree t ON t.manager_id = e.id
GROUP BY e.id, e.name, e.role
ORDER BY e.id;

-- ============================================================
-- 示例 4：场景二 - 商品分类层级树
-- ============================================================
CREATE TABLE IF NOT EXISTS categories (
    id          INT PRIMARY KEY,
    name        VARCHAR(100) NOT NULL,
    parent_id   INT REFERENCES categories(id),
    sort_order  INT DEFAULT 0
);

INSERT INTO categories (id, name, parent_id, sort_order) VALUES
    (1,  '电子产品',     NULL, 1),
    (2,  '服装鞋帽',     NULL, 2),
    (3,  '手机',         1,    1),
    (4,  '电脑',         1,    2),
    (5,  '男装',         2,    1),
    (6,  '女装',         2,    2),
    (7,  '智能手机',     3,    1),
    (8,  '功能机',       3,    2),
    (9,  '笔记本电脑',   4,    1),
    (10, '台式机',       4,    2),
    (11, 'T恤',          5,    1),
    (12, '衬衫',         5,    2),
    (13, '连衣裙',       6,    1),
    (14, 'iPhone',       7,    1),
    (15, '华为Mate',     7,    2)
ON CONFLICT (id) DO NOTHING;

-- 查询完整分类树，包含层级缩进和路径
WITH RECURSIVE category_tree AS (
    -- 锚点：顶级分类
    SELECT
        id,
        name,
        parent_id,
        0 AS level,
        name AS indent_name,
        CAST(id AS VARCHAR) AS path_ids,
        name AS path_names
    FROM categories
    WHERE parent_id IS NULL

    UNION ALL

    -- 递归：子分类
    SELECT
        c.id,
        c.name,
        c.parent_id,
        t.level + 1,
        REPEAT('  ', t.level + 1) || '└─ ' || c.name,
        t.path_ids || ' > ' || c.id,
        t.path_names || ' > ' || c.name
    FROM categories c
    JOIN category_tree t ON c.parent_id = t.id
)
SELECT
    id,
    indent_name AS hierarchical_name,
    level,
    path_ids,
    path_names
FROM category_tree
ORDER BY path_ids;

-- ============================================================
-- 示例 5：查找所有叶子节点（没有子分类的节点）
-- ============================================================
WITH RECURSIVE category_tree AS (
    SELECT id, parent_id, name
    FROM categories
    WHERE parent_id IS NULL

    UNION ALL

    SELECT c.id, c.parent_id, c.name
    FROM categories c
    JOIN category_tree t ON c.parent_id = t.id
)
SELECT id, name
FROM category_tree
WHERE id NOT IN (
    SELECT DISTINCT parent_id
    FROM categories
    WHERE parent_id IS NOT NULL
)
ORDER BY id;

-- ============================================================
-- 示例 6：查找两个节点之间的最短路径
-- ============================================================
WITH RECURSIVE path_finder AS (
    -- 从分类 14（iPhone）开始
    SELECT id, parent_id, name, CAST(name AS VARCHAR) AS full_path
    FROM categories WHERE id = 14

    UNION ALL

    SELECT c.id, c.parent_id, c.name, c.name || ' > ' || p.full_path
    FROM categories c
    JOIN path_finder p ON c.id = p.parent_id
)
SELECT * FROM path_finder;

-- 清理临时表（可选）
-- DROP TABLE IF EXISTS employees;
-- DROP TABLE IF EXISTS categories;