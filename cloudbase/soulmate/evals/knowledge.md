# 项目资料导入和内部对照

在仓库根目录离线运行下列命令。校验命令只输出统计，测试用内存数据库、虚构项目和模型替身。

```sh
rtk proxy node cloudbase/soulmate/scripts/knowledge-import.mjs cloudbase/soulmate/evals/knowledge-template.json
rtk proxy node --test cloudbase/soulmate/tests/knowledge.test.mjs cloudbase/soulmate/tests/project-evidence.test.mjs cloudbase/soulmate/tests/property-visuals.test.mjs
```

## 资料员

复制 knowledge-template.json 到仓库外。每份只对应一个已核准的目录条目。先由运营通过原有目录流程创建项目和房源，确认名称、项目键、条目键、类型和批次。别名不用重复项目名。没有项目归属的资料先隔离。

- sources 记录允许展示的书名、日期（YYYY-MM-DD）和短编号。文件名推断的日期须注明，日期无法确认时暂不入库。locator 写页码、段落号或可回查的章节题号。
- units 仅录已核对的连续面积范围和房厅卫。分散面积分行，code 用大写字母开头。没有可靠对应关系时用空数组。picture 只接受 null 或 floorplan，后者依赖目录已有的授权图和带 ㎡ 的面积标注。没有匹配图或两个户型同面积时不返回特定户型图。不要填写网址、文件标识或原图。
- facts 的 scope 可填 project、building:2、layout:A 或 listing。listing 限 resale_listing 且只指当前条目。topic 取 project-guide.js 导出的 knowledgeTopics。先合并同义问题，每个范围和主题只保留一项。verified 是已核对的摘要，historical 是历史描述，pending 和 conflict 隐去原值，locator 仍需注明资料位置。历史价格和供应不用于当前报价。
- 人工复核所有可展示文字和资料权利，去除联系人、原始内部资料、营销指令和未授权信息。校验器无法证明来源真实或有权披露。原件与工作稿均不进 Git、不传给模型。
- 在受控的内部导入程序调用 `await importGuide(db, input)`，db 是具有相应权限、支持参数化 query 的 PostgreSQL 连接。只对有效目录新增资料，完全相同的输入可重放。变更已审核内容、同名不同项目和同项目多个条目都会受现有唯一约束限制，须先由运营处理。该接口不接受客户端调用。
- 聊天通过 jobContext 获取已授权资料。详情的 projectQuestion 输入为 `{assistantId,key,question}`，返回 `{reply,view,pictures:[{kind,caption}]}`。图片从同一详情的授权媒体按 view 筛选，禁止按标题跨项目搜图。资料读取不产生挂牌、预约或委托。

## 内部模型对照

knowledge.mjs 导出 scenarios 和 compare。四组共 13 轮，逐轮给两个候选相同的合成目录和用户输入，各自保留上一轮回答。评估给定候选中的筛选和证据选择，不测线上召回率。每轮返回两列 results，按输入顺序记录回答、耗时、首字、成本与独立评分。knowledge-v1.rubric.md 为评分依据，事实和权限均须满分，其他项不能为零。

仅在获准的内部运行器中，将 Kimi 与 DeepSeek 各自的标准连接封装为 `connectedModel(label, settings, secret)`，或注入已有的 `{name, complete(messages)}`。调用 `await compare([left, right], judge.complete)`。评审者须独立，返回 JSON 文本。一次完整运行有 26 次候选调用和 26 次评审调用，可能计费。没有自动运行入口。报告仅供内部使用。

标准 completion 只返回文本，故只能记录完整响应耗时。带计量的适配器可返回 `{text, firstTokenMs, cost, currency}`，首字取首个可见文本事件，成本来自实际账单，币种使用三位大写代码。不可用的指标为 null，不用总耗时代替首字，不将未知费用当作零。离线测试不代表模型得分、成本或延迟。
