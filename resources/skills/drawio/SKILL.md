---
name: draw.io 流程图与架构图
description: 当需要绘制、修改或迭代正式流程图、系统架构图、分层拓扑图、跨部门泳道图、时序图、ER/UML 图，或用户提到 draw.io / drawio / 流程图 / 架构图且希望在侧边栏实时预览、手工微调或导出 PNG/SVG 时使用。
---

# draw.io 流程图与架构图

> CA 右侧预览面板内置离线 draw.io 实时画布（默认亮色白纸 + `simple` 原生界面，可一键切换暗色画布与其他界面风格）：写入或更新 `.drawio` 后会自动热更新、保留画布 Ctrl+Z 撤销栈，并对本次变更节点做 3 秒橙金高亮；用户在画布拖拽微调后会自动以**明文 XML** 写回文件，选中节点后还可点「问 AI」带着精准 `id` 让你局部修改。

## 一、选型边界（Mermaid vs draw.io）

- **用 Mermaid（内联代码块）**：节点少于 8 个的简短说明图、轻量时序/状态流转，不需要手工排版或独立文件交付。
- **用 draw.io（工作区 `.drawio` 文件）**：
  - 系统分层架构图、微服务/网络拓扑、跨角色泳道图、业务流程图、ER/UML 图；
  - 节点较多（≥ 8 个）、需要分组框/泳道容器或精细避障布线；
  - 需要用户在侧边栏**实时看图、手动微调、选中节点定向让 AI 修改**，或导出高清 PNG/SVG / 交付给团队用 draw.io 打开。

## 二、工作流与人机双向协同纪律

1. **落盘路径**：默认写到工作区 `diagrams/<清晰英文或中文名>.drawio`（若用户指定了路径则按用户路径）。
2. **画前先做空间规划**：写 XML 前先在心里（或简短 2–3 句）规划好分区、主流程方向与绕线通道，避免边写边堆导致节点重叠或连线穿框。
3. **首次建图**：用 `write` 一次性写入完整、明文、未压缩的 `<mxfile>` XML，**禁止包含 XML 注释 `<!-- ... -->`**（draw.io 保存时会剥离注释，破坏后续 `edit` 匹配）。
4. **写完自检（必跑）**：运行校验脚本检查 XML 良构性、ID 唯一性、重叠、越界、端口、单页尺寸与暗色兼容性：
   ```bash
   node "<本 SKILL.md 所在目录>/scripts/validate_drawio.mjs" "diagrams/<name>.drawio"
   ```
   若报告错误或告警，立刻用 `edit` 修正再交付。
5. **二次迭代 / 选中节点局部修改（必守）**：
   - 用户可能在右侧画布手动拖过节点并已自动保存。**修改已有 `.drawio` 前必须先 `read` 最新文件内容**，不要凭记忆覆盖！
   - 当用户通过画布「问 AI」发来具体 cell `id` 时，精准定位对应 `<mxCell id="...">` 做局部 `edit`，保留其余节点的坐标与样式。
   - 移动节点时，**必须同步更新关联连线的端口（`exitX/Y`、`entryX/Y`）和旧 `<Array as="points">` waypoints**，避免旧折点把连线拉歪。
   - **禁止**把 `<diagram>` 内容压缩为 base64/deflate 字符串——始终写可读明文 `<mxGraphModel>`。

## 三、单页视口与结构硬规范（原生感的核心）

1. **必备骨架**：`<mxGraphModel>` 保持 `grid="1" gridSize="10" page="1"`；`<root>` 内有且仅有一个 `<mxCell id="0"/>` 和 `<mxCell id="1" parent="0"/>`；所有 `<mxCell>` 均为平级兄弟节点，**严禁嵌套 `<mxCell>`**。
2. **单页紧凑视口纪律（关键）**：
   - 标准流程图/架构图尽量控制在 **`x: 0~800, y: 0~600`** 以内（多泳道或复杂架构也不宜超过 `1000×720`；单个容器最大 `700×550`），从 `x=40, y=40` 起步，紧凑分组，让整张图在右侧预览栏接近 100% 缩放就能看清全部文字，不跨分页线。
   - **禁止画 `2000×2500` 超巨型长条图**！超过 ~18 个节点或 >4 条泳道时，拆分为多个 `<diagram id="..." name="...">` 页签（例如第 1 页「主流程总览」，第 2 页「异常处理与细节」），每个页签聚焦一个视图。
3. **语义化 ID**：使用可读 ID（如 `svc-api`、`db-pg`、`edge-api-db`、`lane-ops`），单页内严禁重复。
4. **防文字截断与富文本排版**：
   - 节点必须加 `whiteSpace=wrap;html=1;`；在 `html=1` 下换行用 `&lt;br&gt;`，主标题可用 `&lt;b&gt;标题&lt;/b&gt;&lt;br&gt;简短说明` 做出清晰层次（**不要写 `\n`**）。
   - **宽高估算**：中文约 `15px/字`、英文/数字约 `8px/字`，左右再加 `≥ 30px` 留白；常规节点宽 `120~180`、高 `50~64`；多行文本每行至少预留 `20px` 高。
   - **菱形判断框（`rhombus`）**：有效文字区域约为外框 55%，宽高比同等字数矩形多留 ~40%（6–8 个中文字建议 `width >= 150, height >= 80`）。
   - 节点间留足走线通道（同流向间距 `50~80px`，跨列/跨行留 `60~100px`），坐标对齐 `10` 的倍数。
5. **XML 转义**：`value` 内的 `&`、`<`、`>`、`"` 必须转义为 `&amp;`、`&lt;`、`&gt;`、`&quot;`（HTML 标签写作 `&lt;b&gt;`、`&lt;br&gt;`；字面量 `<`/`>` 写作 `&amp;lt;`/`&amp;gt;`）。

## 四、8 条严格连线与避障规则

1. **每条边必须显式指定端口**：统一使用 `edgeStyle=orthogonalEdgeStyle;rounded=1;orthogonalLoop=1;jettySize=auto;html=1;`，**明确写清 `exitX;exitY;entryX;entryY;`**（不要省掉让引擎盲猜导致从奇怪边穿出）。
2. **禁止四角连接**：严禁同时取端点的角点（如 `exitX=1;exitY=1` 或 `entryX=0;entryY=0`），一律连接边中点或边上偏置点。
3. **多边错开，绝不共线**：连接同一对节点的多条边，或从同一节点某侧发出的多条边，必须错开端口（例如 `exitY=0.3` 与 `exitY=0.7`，不要都用 `0.5`）。
4. **双向边走相对侧**：A → B 与 B → A 分走相反两侧或错开高度，避免箭杆重合。
5. **遇障碍必加 Waypoints 绕行**：连线路径之间如有其他节点阻挡，**必须**在 `<mxGeometry relative="1" as="geometry">` 内添加 `<Array as="points"><mxPoint x="..." y="..."/></Array>`，以水平/垂直折线绕开障碍外缘 `20~30px`；长距离回折线沿整图外侧通道走，**绝不横穿中间节点**。
6. **主流程保持单一顺流方向**：优先从左到右（`exitX=1;exitY=0.5;entryX=0;entryY=0.5;`）或从上到下（`exitX=0.5;exitY=1;entryX=0.5;entryY=0;`）；多条交叉线可加 `jumpStyle=arc;jumpSize=10;` 提升可读性。
7. **标签不压线、不压框**：带文字的连线必须加 `labelBackgroundColor=default;`；有标签的连线在起止节点间纵向留 `≥ 60px`、横向留足「标签宽 + `40px`」；判断菱形的各出口分支标签必须互异，且每条分支都有明确终点。
8. **容器与泳道相对坐标**：容器内子节点必须写 `parent="容器ID"`，坐标相对容器左上角计算；水平标题容器（`startSize=30`）子节点 `y >= 44`，四周留 `≥ 20px` 内边距。

## 五、draw.io 原生柔和配色（亮/暗双模式都自然）

使用 **draw.io 官方经典柔和色板**——它与 draw.io 的亮色白纸及暗色自适应引擎天然契合：

- **常规步骤 / 核心服务（蓝）**：`fillColor=#dae8fc;strokeColor=#6c8ebf;`
- **起止节点 / 数据存储 / 成功（绿）**：`fillColor=#d5e8d4;strokeColor=#82b366;`
- **决策判断 / 网关 / 审批（黄）**：`fillColor=#fff2cc;strokeColor=#d6b656;`
- **异常 / 拒绝 / 告警（红）**：`fillColor=#f8cecc;strokeColor=#b85450;`
- **异步队列 / 缓存 / 扩展（紫）**：`fillColor=#e1d5e7;strokeColor=#9673a6;`
- **外部系统 / 中性模块（灰）**：`fillColor=#f5f5f5;strokeColor=#666666;`
- **透明分组框**：`rounded=1;dashed=1;fillColor=none;strokeColor=#94a3b8;verticalAlign=top;align=left;spacingLeft=10;spacingTop=6;fontStyle=1;`
- **原生泳道**：`swimlane;startSize=30;rounded=1;collapsible=0;`

**暗色适配避坑（必守）**：
- **默认省略 `fontColor`**：让 draw.io 自动采用 `light-dark(#000000, #ffffff)`，在白纸和暗底上都清晰自然；
- **不要写 `swimlaneFillColor=#ffffff`**，也**不要画纯黑大标题横幅**（`fillColor=#0f172a;fontColor=#ffffff`）——在暗色画布下 draw.io 自动反色会把白底反成隐形黑、把黑横幅反成刺眼亮灰；
- 如确需为明/暗模式分别指定特殊颜色，请显式使用 draw.io v32 原生语法：`fillColor=light-dark(#eff6ff,#172554);fontColor=light-dark(#1e3a8a,#bfdbfe);`。

## 六、标准样板与分图型公式

### 样板 1：紧凑标准流程图（含判断分支与绕行 Waypoint，`760×340` 一屏可读）

```xml
<mxfile host="PiDesktop" agent="PiDesktop" version="24.0.0" type="device">
  <diagram id="flow-main" name="主流程">
    <mxGraphModel dx="1000" dy="600" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="827" pageHeight="583" math="0" shadow="0">
      <root>
        <mxCell id="0"/>
        <mxCell id="1" parent="0"/>
        <mxCell id="start" value="&lt;b&gt;接收请求&lt;/b&gt;" style="rounded=1;arcSize=50;whiteSpace=wrap;html=1;fillColor=#d5e8d4;strokeColor=#82b366;fontSize=12;" vertex="1" parent="1">
          <mxGeometry x="40" y="130" width="110" height="48" as="geometry"/>
        </mxCell>
        <mxCell id="auth" value="鉴权通过？" style="rhombus;whiteSpace=wrap;html=1;fillColor=#fff2cc;strokeColor=#d6b656;fontSize=12;" vertex="1" parent="1">
          <mxGeometry x="210" y="114" width="130" height="80" as="geometry"/>
        </mxCell>
        <mxCell id="biz" value="&lt;b&gt;业务处理&lt;/b&gt;&lt;br&gt;校验并落库" style="rounded=1;whiteSpace=wrap;html=1;fillColor=#dae8fc;strokeColor=#6c8ebf;fontSize=12;" vertex="1" parent="1">
          <mxGeometry x="420" y="124" width="130" height="60" as="geometry"/>
        </mxCell>
        <mxCell id="done" value="&lt;b&gt;返回 200&lt;/b&gt;" style="rounded=1;arcSize=50;whiteSpace=wrap;html=1;fillColor=#d5e8d4;strokeColor=#82b366;fontSize=12;" vertex="1" parent="1">
          <mxGeometry x="620" y="130" width="110" height="48" as="geometry"/>
        </mxCell>
        <mxCell id="reject" value="&lt;b&gt;返回 401&lt;/b&gt;&lt;br&gt;拒绝访问" style="rounded=1;whiteSpace=wrap;html=1;fillColor=#f8cecc;strokeColor=#b85450;fontSize=12;" vertex="1" parent="1">
          <mxGeometry x="210" y="260" width="130" height="56" as="geometry"/>
        </mxCell>
        <mxCell id="e1" style="edgeStyle=orthogonalEdgeStyle;rounded=1;orthogonalLoop=1;jettySize=auto;html=1;endArrow=block;endFill=1;exitX=1;exitY=0.5;entryX=0;entryY=0.5;" edge="1" parent="1" source="start" target="auth">
          <mxGeometry relative="1" as="geometry"/>
        </mxCell>
        <mxCell id="e2" value="通过" style="edgeStyle=orthogonalEdgeStyle;rounded=1;orthogonalLoop=1;jettySize=auto;html=1;labelBackgroundColor=default;endArrow=block;endFill=1;exitX=1;exitY=0.5;entryX=0;entryY=0.5;" edge="1" parent="1" source="auth" target="biz">
          <mxGeometry relative="1" as="geometry"/>
        </mxCell>
        <mxCell id="e3" style="edgeStyle=orthogonalEdgeStyle;rounded=1;orthogonalLoop=1;jettySize=auto;html=1;endArrow=block;endFill=1;exitX=1;exitY=0.5;entryX=0;entryY=0.5;" edge="1" parent="1" source="biz" target="done">
          <mxGeometry relative="1" as="geometry"/>
        </mxCell>
        <mxCell id="e4" value="失败" style="edgeStyle=orthogonalEdgeStyle;rounded=1;orthogonalLoop=1;jettySize=auto;html=1;labelBackgroundColor=default;endArrow=block;endFill=1;strokeColor=#b85450;exitX=0.5;exitY=1;entryX=0.5;entryY=0;" edge="1" parent="1" source="auth" target="reject">
          <mxGeometry relative="1" as="geometry"/>
        </mxCell>
        <mxCell id="e-retry" value="刷新令牌重试" style="edgeStyle=orthogonalEdgeStyle;rounded=1;orthogonalLoop=1;jettySize=auto;html=1;labelBackgroundColor=default;dashed=1;endArrow=block;endFill=1;exitX=0;exitY=0.5;entryX=0.5;entryY=1;" edge="1" parent="1" source="reject" target="start">
          <mxGeometry relative="1" as="geometry">
            <Array as="points">
              <mxPoint x="95" y="288"/>
            </Array>
          </mxGeometry>
        </mxCell>
      </root>
    </mxGraphModel>
  </diagram>
</mxfile>
```

### 样板 2：泳道图精确网格公式

- **竖向泳道（默认，角色标题在顶部）**：
  - 泳道并排紧贴：`style="swimlane;startSize=30;collapsible=0;whiteSpace=wrap;html=1;"`，等高 `h = 100 * rows + 40`，`w = 220`，第 `i` 条泳道 `x = 40 + 220 * i, y = 40`。
  - 每行步进 `100px`：常规步骤 `parent="lane-id"`、`x = 40, y = 50 + 100 * row, w = 140, h = 56`；菱形判断 `y = 40 + 100 * row, w = 140, h = 76`。
  - 向下连下一行：`exitX=0.5;exitY=1;entryX=0.5;entryY=0;`；同行跨泳道：`exitX=1;exitY=0.5;entryX=0;entryY=0.5;`（向左则 `exitX=0` 进 `entryX=1`）；回溯早先步骤从侧面绕行外侧通道。
- **横向泳道（用户明确要求横向时）**：
  - 泳道上下紧贴：`style="swimlane;horizontal=0;startSize=30;collapsible=0;whiteSpace=wrap;html=1;"`，`y = 40 + 130 * i, h = 130, w = 160 * cols + 40`；步骤 `x = 50 + 160 * col, y = 35, w = 120, h = 56`。

### 常用图元 style 速查

- **数据库圆柱**：`shape=cylinder3;whiteSpace=wrap;html=1;boundedLbl=1;backgroundOutline=1;size=12;fillColor=#d5e8d4;strokeColor=#82b366;`
- **消息队列/子流程**：`shape=process;whiteSpace=wrap;html=1;backgroundOutline=1;fillColor=#e1d5e7;strokeColor=#9673a6;`
- **外部云/第三方**：`ellipse;shape=cloud;whiteSpace=wrap;html=1;fillColor=#f5f5f5;strokeColor=#666666;`
- **附带业务元数据（Edit Data 可查看）**：`<object id="srv-1" label="API 网关" ip="10.0.0.5" owner="基础架构"><mxCell style="rounded=1;whiteSpace=wrap;html=1;fillColor=#dae8fc;strokeColor=#6c8ebf;" vertex="1" parent="1"><mxGeometry x="40" y="40" width="130" height="56" as="geometry"/></mxCell></object>`

## 七、交付格式

文件落盘并通过校验后，简洁回复（不必复述整张图的所有文字——用户在右侧画布能直接看到）：
1. 生成/更新的文件路径（如 `diagrams/order-flow.drawio`）与页签摘要；
2. 关键结构或本次改动说明（1–3 句）；
3. 提示用户可在右侧画布直接拖拽微调、切换亮/暗与界面风格、导出 PNG/SVG，或选中任意节点点击「问 AI」定向修改。
