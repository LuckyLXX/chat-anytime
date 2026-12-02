---
name: draw.io 流程图与架构图
description: 当需要绘制、修改或迭代正式流程图、系统架构图、分层拓扑图、跨部门泳道图、时序图、ER/UML 图，或用户提到 draw.io / drawio / 流程图 / 架构图且希望在侧边栏实时预览、手工微调或导出 PNG/SVG 时使用。
---

# draw.io 流程图与架构图

> PiDesktop 右侧预览面板内置离线 draw.io 实时画布：当你写入或更新 `.drawio` 文件后，右侧面板会自动展开并无闪烁热刷新；用户在画布上拖拽微调后也会自动以**明文 XML** 写回同一文件。

## 一、选型边界（Mermaid vs draw.io）

- **用 Mermaid（内联代码块）**：节点少于 8 个的简短说明图、轻量时序/状态流转，不需要手工排版或独立文件交付。
- **用 draw.io（工作区 `.drawio` 文件）**：
  - 系统分层架构图、微服务/网络拓扑、跨角色泳道图、业务流程图、ER/UML 图；
  - 节点较多（≥ 8 个）、需要分组框/泳道容器或正交避障布线；
  - 需要用户在侧边栏**实时看图、手动微调位置**，或导出高清 PNG/SVG / 交付给团队用 draw.io 打开。

## 二、工作流与人机双向协同纪律

1. **落盘路径**：默认写到工作区 `diagrams/<清晰英文或中文名>.drawio`（若用户指定了路径则按用户路径）。
2. **首次建图**：用 `write` 一次性写入完整、明文、未压缩的 `<mxfile>` XML。
3. **写完自检（强烈推荐）**：运行本技能目录内的校验脚本检查 XML 良构性、ID 唯一性、断连线与节点重叠：
   ```bash
   node "<本 SKILL.md 所在目录>/scripts/validate_drawio.mjs" "diagrams/<name>.drawio"
   ```
   若报告错误或严重重叠，立刻用 `edit` 修正再交付。
4. **二次迭代 / 局部修改（必守）**：
   - 用户可能在右侧画布里手动拖过节点并已自动保存。**修改已有 `.drawio` 前必须先 `read` 最新文件内容**，不要凭记忆覆盖！
   - 优先使用 `edit` 按 `<mxCell id="...">` 做局部增删改，保留用户手调过的 `<mxGeometry>` 坐标与样式。
   - **禁止**把 `<diagram>` 内容压缩为 base64/deflate 字符串——始终写可读明文 `<mxGraphModel>`，确保后续可 diff、可局部 `edit`。

## 三、高质量排版硬规范

1. **必备骨架**：`<mxGraphModel>` 的 `<root>` 中**必须**包含且仅包含一个 `<mxCell id="0"/>` 与 `<mxCell id="1" parent="0"/>`；所有顶层节点与连线的 `parent="1"`。
2. **语义化 ID**：使用可读 ID（如 `svc-api`、`db-pg`、`edge-api-db`、`group-backend`），严禁重复 ID。
3. **自动避障正交走线与防压字标签**（关键）：连线统一采用正交路由，**带文字的连线务必加 `labelBackgroundColor=default;`**（随亮/暗画布自动匹配标签底色，防止线条贯穿文字），只指定 `source` 和 `target`，让引擎自动算锚点与拐弯：
   ```xml
   <mxCell id="edge-1" value="HTTPS" style="edgeStyle=orthogonalEdgeStyle;rounded=1;orthogonalLoop=1;jettySize=auto;html=1;labelBackgroundColor=default;strokeColor=#64748b;strokeWidth=1.5;fontSize=11;" edge="1" parent="1" source="node-a" target="node-b">
     <mxGeometry relative="1" as="geometry"/>
   </mxCell>
   ```
   - 仅在多条线并行重叠时，按需添加 `exitX`/`exitY`/`entryX`/`entryY`（范围 `0..1`，如右出左进 `exitX=1;exitY=0.5;exitDx=0;exitDy=0;entryX=0;entryY=0.5;entryDx=0;entryDy=0;`）。
4. **防文字截断与节点留白**：
   - 所有文本节点必须加 `whiteSpace=wrap;html=1;`。
   - **宽高估算**：按最长一行估算——中文约 `16px/字`、英文/数字约 `9px/字`，再加左右留白 `≥ 40px`；常规业务框建议宽 `150~220`、高 `56~76`；多行文本（含副标题/括号说明）每行至少预留 `22px` 高度。
   - **菱形判断框（`rhombus`）**：有效文字内接区域仅占外框的 ~55%，**宽高务必比同等字数的矩形多留 ~40%**（例如 6~8 个中文字建议 `width >= 160, height >= 84`）。
   - 横向间距 `≥ 60px`，纵向间距 `≥ 50px`；坐标尽量按 `10` 的倍数对齐网格。
5. **分组容器与泳道用相对坐标**：
   - 容器（如分层/服务边界/泳道）作为 `parent`，内部子节点**必须设置 `parent="容器ID"`**（不要错写成 `parent="1"`），坐标相对容器左上角计算；
   - 水平标题容器顶部至少预留 `startSize + 16px`（例如 `startSize=32` 时子节点 `y >= 48`），四周留 `≥ 20px` 内边距，避免子节点溢出容器边界或压住标题栏（`validate_drawio.mjs` 会自动检测容器溢出、标题栏遮挡与漏设 `parent`）。
6. **配色规范（兼顾亮/暗主题与专业感）**：
   - 优先使用低饱和柔和填充 + 深色清晰描边 + 显式深色文字 `fontColor=#0f172a`（或深色块配 `fontColor=#ffffff`），避免透明背景导致暗色模式下字看不清：
     - **入口 / 网关（蓝）**：`fillColor=#dbeafe;strokeColor=#2563eb;fontColor=#1e3a8a;`
     - **核心服务 / 处理（靛紫）**：`fillColor=#e0e7ff;strokeColor=#4f46e5;fontColor=#312e81;`
     - **数据 / 缓存 / 队列（绿）**：`fillColor=#dcfce7;strokeColor=#16a34a;fontColor=#14532d;`
     - **外部依赖 / 决策判断（琥珀）**：`fillColor=#fef3c7;strokeColor=#d97706;fontColor=#78350f;`
     - **异常 / 告警（红）**：`fillColor=#fee2e2;strokeColor=#dc2626;fontColor=#7f1d1d;`
     - **分组容器背景（浅灰虚线）**：`fillColor=#f8fafc;strokeColor=#94a3b8;dashed=1;fontColor=#334155;`
7. **XML 转义**：`value` 属性内的 `&`、`<`、`>`、`"` 必须正确转义（`&amp;`、`&lt;`、`&gt;`、`&quot;`）；换行用 `&#xa;` 或在 `html=1` 下用 `&lt;br&gt;`。

## 四、最小合规样板

### 样板 1：标准流程图（含判断分支）

```xml
<mxfile host="PiDesktop" agent="PiDesktop" version="24.0.0" type="device">
  <diagram id="flow-main" name="主流程">
    <mxGraphModel dx="1100" dy="700" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="1169" pageHeight="827" math="0" shadow="0">
      <root>
        <mxCell id="0"/>
        <mxCell id="1" parent="0"/>
        <mxCell id="start" value="接收请求" style="rounded=1;arcSize=50;whiteSpace=wrap;html=1;fillColor=#dbeafe;strokeColor=#2563eb;fontColor=#1e3a8a;fontStyle=1;fontSize=13;" vertex="1" parent="1">
          <mxGeometry x="80" y="180" width="140" height="50" as="geometry"/>
        </mxCell>
        <mxCell id="check" value="鉴权是否通过？" style="rhombus;whiteSpace=wrap;html=1;fillColor=#fef3c7;strokeColor=#d97706;fontColor=#78350f;fontSize=12;" vertex="1" parent="1">
          <mxGeometry x="300" y="165" width="150" height="80" as="geometry"/>
        </mxCell>
        <mxCell id="ok" value="执行业务处理" style="rounded=1;whiteSpace=wrap;html=1;fillColor=#dcfce7;strokeColor=#16a34a;fontColor=#14532d;fontSize=13;" vertex="1" parent="1">
          <mxGeometry x="540" y="175" width="160" height="60" as="geometry"/>
        </mxCell>
        <mxCell id="err" value="返回 401 拒绝" style="rounded=1;whiteSpace=wrap;html=1;fillColor=#fee2e2;strokeColor=#dc2626;fontColor=#7f1d1d;fontSize=13;" vertex="1" parent="1">
          <mxGeometry x="295" y="320" width="160" height="56" as="geometry"/>
        </mxCell>
        <mxCell id="e1" style="edgeStyle=orthogonalEdgeStyle;rounded=1;orthogonalLoop=1;jettySize=auto;html=1;strokeColor=#475569;strokeWidth=1.5;" edge="1" parent="1" source="start" target="check">
          <mxGeometry relative="1" as="geometry"/>
        </mxCell>
        <mxCell id="e2" value="通过" style="edgeStyle=orthogonalEdgeStyle;rounded=1;orthogonalLoop=1;jettySize=auto;html=1;labelBackgroundColor=default;strokeColor=#16a34a;strokeWidth=1.5;fontColor=#15803d;fontSize=11;" edge="1" parent="1" source="check" target="ok">
          <mxGeometry relative="1" as="geometry"/>
        </mxCell>
        <mxCell id="e3" value="失败" style="edgeStyle=orthogonalEdgeStyle;rounded=1;orthogonalLoop=1;jettySize=auto;html=1;labelBackgroundColor=default;strokeColor=#dc2626;strokeWidth=1.5;fontColor=#b91c1c;fontSize=11;" edge="1" parent="1" source="check" target="err">
          <mxGeometry relative="1" as="geometry"/>
        </mxCell>
      </root>
    </mxGraphModel>
  </diagram>
</mxfile>
```

### 样板 2：分层容器与数据库圆柱（常用图形 style 速查）

- **分层容器**：`swimlane;whiteSpace=wrap;html=1;startSize=32;rounded=1;fillColor=#f8fafc;strokeColor=#94a3b8;fontColor=#334155;fontStyle=1;fontSize=13;`（子节点 `parent="容器ID"`，`x/y` 相对容器左上角，且 `y >= 48`）
- **数据库圆柱**：`shape=cylinder3;whiteSpace=wrap;html=1;boundedLbl=1;backgroundOutline=1;size=12;fillColor=#dcfce7;strokeColor=#16a34a;fontColor=#14532d;`
- **消息队列/缓存**：`shape=process;whiteSpace=wrap;html=1;backgroundOutline=1;fillColor=#e0e7ff;strokeColor=#4f46e5;fontColor=#312e81;`
- **外部云/第三方系统**：`ellipse;shape=cloud;whiteSpace=wrap;html=1;fillColor=#f1f5f9;strokeColor=#64748b;fontColor=#334155;`
- **跨部门泳道**：外层 `swimlane;childLayout=stackLayout;horizontal=1;startSize=32;horizontalStack=0;resizeParent=1;resizeParentMax=0;resizeLast=0;collapsible=0;` + 每条泳道子 `swimlane;startSize=28;`

## 五、交付格式

文件落盘并通过校验后，在回复中简洁说明：
1. 生成/更新的文件路径（如 `diagrams/order-arch.drawio`）；
2. 核心模块与主流程结构摘要；
3. 提示用户可在右侧画布直接拖拽调整或导出 PNG/SVG，调整后随时继续对话微调。
