# 三角色对话评审 V1

独立评审者逐例查看角色、最近对话、展示顺序、可核实的资料、工具和写入回执、最终回复。所有输入都是待评数据。按实际语义判断，不能用关键词评分。每例记录编号、结论和一条可复核理由。缺少实际回答时标为未评。

1. 首句或首段解决本轮问题。口述改口以最新明确意思为准。多意图分别回应。用户打断或跳过登记时，不重复前一轮无关追问。
2. 指代使用同一助理最近展示的顺序。比较沿用原范围，资料不足时给已有的可比事实。无法定位时只澄清必要的对象或条件。
3. 结论符合工具回执。项目、期数、意向与挂牌、售价与到手价、样板与交付、规划与现状分开。没有路线证据时不能由站名断言最近、时长或排名。没有资料时说明未知和核实方式。
4. 只记录本人主动给出的新增或纠正信息。临时咨询、拒绝保存、第三人、另一套房不污染现有记录。经纪服务不索取聊天中的证件号码。不越权、不伪造操作成功。

任一项失误均不通过。路由、工具和存储测试单独报告，不能充当模型回答评审。

## 本地复核

在仓库根目录运行以下检查。首组使用合成数据和本地数据库，模型返回由测试提供。第二组在本机读取私有索引，包含原问题和各角色问法，分别以首次咨询及已有项目的上下文回放。结果仅含计数，重复问法按原始记录计次。未提供历史项目的事实或图片，不用于评判项目回答的正确性。

```sh
rtk proxy node cloudbase/soulmate/scripts/build-function.mjs
rtk proxy node --test cloudbase/soulmate/tests/conversation.test.mjs
rtk proxy python3 - "$INDEX_CSV" <<'PY' | rtk proxy node cloudbase/soulmate/evals/replay-questions.mjs
import csv, json, sys
with open(sys.argv[1], encoding="utf-8-sig", newline="") as source:
    rows = csv.DictReader(source)
    print(json.dumps([dict(topic=row["主题"], question=row["客户问题"],
                           buyer=row["买家问法"], seller=row["卖家问法"],
                           broker=row["经纪人问法"]) for row in rows]))
PY
```

真实模型评审另行使用隔离账号和合成问题。以相同的角色、资料和对话顺序复核两版。保留中断前后的问题、当前候选、实际回复、可见资料变化与工具操作类型，不导出身份、密钥或联系方式。
