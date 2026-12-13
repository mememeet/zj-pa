# 知己 Web 与微信云开发

知己入口 `/soulmate/` 使用 zj-pa 的 React、Lingui、共享控件和 Pi Agent 核心；服务端统一为 CloudBase 身份认证、普通云函数、PostgreSQL 和私有存储。原 zj-pa 产品入口、API、连接器和桌面能力保留，数据库迁移没有覆盖原应用。

## Agent 与权限

`PiCloudRuntime` 复用仓库的 Pi Agent、OpenAI 兼容协议、工具调用及断点协议。云函数持有模型密钥、工具授权、参数校验和确认事务；前端只表达意图、渲染状态。读进展、房源、事项和文本素材，以及整理操作／记忆建议均通过工具执行。建议有独立回执，确认前不改变业务；失败回执阻止把失败建议说成已执行；每轮需实际核对，零工具回执的回复转为可恢复失败，不发布模型原文。助理名称由模型结构化概括，不提供命名表单。

同一 CloudBase 用户对应一个安家真实账户，经纪资格共用；同身份可建多个独立助理。需求、房源、聊天、草稿、素材、记忆和连接授权按助理隔离。CAAC 任务只收到当前有效的授权上下文，不包含私人聊天、记忆或其他助理数据。经纪人新受托事项默认进入其第一位经纪助理。

工具按调用编号缓存回执，任务有租约、尝试编号和断点。撤回、过期、条件变化、预约改期和新一轮授权都会重新校验；旧执行不能用新的授权提交迟到结果。正常提交后立即异步唤醒执行函数，定时触发器负责中断恢复，失败可手动重试。

## 运行与部署

本机日常使用采用一个普通 CloudBase 账号，无需登记联调身份。先确认本机 `codex login status` 已登录，在仓库根目录运行：

```sh
rtk proxy npm run workbench
```

入口为 `http://127.0.0.1:19728/soulmate/`，Web 与本机 Codex 一起启动，业务数据仍在 CloudBase。登录后为当前账号登记执行器，新建助理自动连接本机 Codex；同一账号可添加多个助理。模型沿用本机 Codex 当前配置，通过独立临时 app-server 线程调用真实业务工具，不恢复其他 Codex 对话。登录凭据留在本机，云端只保存模型名称、执行方式和助理授权；操作与记忆建议仍须本人确认。

执行器仅监听回环地址，通过同源配对与 HttpOnly Cookie 接收通知；CloudBase 短期访问令牌只放内存，浏览器独立管理登录续期。执行器密钥按账号保存到系统应用支持目录，权限0600；不用联调脚本中的账号或密钥。可选的本机网络代理配置为系统应用支持目录 `AnjiaSoulmate/workbench.json` 中的 `proxy`，也支持标准 `HTTPS_PROXY`，不会写入仓库。退出会断开本机配对。

配对状态在用户操作、通知重连和恢复焦点时核对；本机服务重启或Cookie失效后可重新配对，浏览器没有定时轮询业务状态。同一账号重新配对复用当前有效Cookie，退出会撤销旧配对；账号切换后的迟到握手不能恢复旧状态。新增助理保留已选连接的名称和模型。任务达到一轮处理数量后立即继续处理剩余任务，不等待下一次用户操作。

Codex运行时的确定性测试覆盖原生工具边界、断点先于写入、已完成回执复用、已完成回复不再次调用模型及取消；本机配对测试覆盖服务重启、断线修复、账号切换和退出。工具调用成功并不替代本人确认：私人记忆或业务操作建议仍在云端保存为待确认记录，确认后才执行。

非提交配置为 `apps/web/.env.local`：`VITE_SOULMATE_ENV`、`VITE_SOULMATE_REGION`、`VITE_SOULMATE_ACCESS_KEY`。Publishable Key 不替代用户登录。当前环境使用用户名密码登录，账户管理在 CloudBase 控制台完成。

```sh
rtk pnpm --filter @rakazo/web dev
rtk pnpm --filter @rakazo/web check
rtk pnpm --filter @rakazo/web build
rtk proxy node cloudbase/soulmate/scripts/prepare-migration.mjs cloudbase/soulmate/migrations/010_handoff_consent_versions.sql
rtk proxy node cloudbase/soulmate/scripts/package-function.mjs
```

`anjia-migrations/` 保留原 17 份安家业务迁移。`migrations/001–014` 为增量，部署包装包含事务锁与源码哈希；已应用版本不得改写，应继续新增迁移。云端只给 `service_role` 开放公开 RPC 包装，内部执行接口和表不向浏览器授权。

当前执行函数名为 `soulmate-agent-runtime`，入口 `index.main`，Node.js 22.21、512 MB、180 秒。正式模型联调中256 MB曾触发内存上限，已提高至512 MB并保留失败与恢复凭据。兼容模型可能将推理计入输出预算，当前每轮上限4096 tokens；截断回复视为失败，不提交为完成。原函数的运行版本不能原地升级，因此保留旧入口兼容上轮能力，新 Agent 请求使用新函数；数据仍在同一环境。打包脚本安装锁定依赖并将 `node_modules` 放入 ZIP，上传时选择“部署且不安装依赖”。

服务端 `SOULMATE_ENCRYPTION_KEY` 为 32 随机字节的 Base64，保护连接密钥和内部唤醒能力。它不进入仓库、ZIP、前端、日志或报告。PG Storage 服务端读取需在控制台给函数显式配置 `SOULMATE_STORAGE_APIKEY`（service_role API Key），存储 SDK 单独使用该权限，业务 RPC 与调用者身份继续使用运行时临时凭证；不能借用浏览器登录或把桶改公开；不要同时开启平台的 `CLOUDBASE_APIKEY` 自动注入。当前存储凭证选择 90 天有效期，需在到期前轮换。Node SDK v4 使用明确的环境 ID；`SYMBOL_CURRENT_ENV` 在当前版本不兼容。定时恢复使用服务端签名的触发器名，配置应保持私有。`review/probe.mjs` 通过签名读取运行版本、模块哈希及异步唤醒结果，不输出凭据。

## 隔离联调

`review/` 是本机验收工具。用户、Ed25519 执行器密钥和本机模型配置只保存在系统的应用支持目录，仓库没有默认密码。注册的执行器必须同时通过 CloudBase 用户登录、签名、nonce 和助理连接授权；本机模型密钥不会上传云端。

联调账号通过管理员登记到 `review_member`，使用原 `anjia_workbench` 的隔离交易规则，且按本轮成员组进一步过滤。普通账号不能进入 `/admin/soulmate/`，正式账号不会被自动转入联调。测试收据和测试凭据仅供隔离交易，不产生真实支付、过户或法律凭据。

```sh
rtk proxy node cloudbase/soulmate/review/provision.mjs buyer
rtk proxy node cloudbase/soulmate/review/bridge.mjs
rtk proxy node cloudbase/soulmate/review/transaction.mjs setup
rtk proxy node cloudbase/soulmate/review/transaction.mjs consult
rtk proxy node cloudbase/soulmate/review/transaction.mjs trade
```

以上步骤会写入隔离数据，需先准备专用账号。实际页面已使用独立来源分别登录买家、卖家、经纪人和联调运营，端口为 19728–19731。只有显式设置 `SOULMATE_REVIEW_BRIDGE=1` 才会代理本机执行器通知；该桥只发送变化信号，全部业务和权限仍在 CloudBase。浏览器不轮询，签名过期后按需续期，断线与焦点恢复时补读。

## 验证与边界

```sh
rtk proxy node --test cloudbase/soulmate/functions/soulmate/service.test.cjs cloudbase/soulmate/tests/*.test.mjs
rtk pnpm exec vitest run packages/testkit/src/runtime/pi-offline.test.ts packages/testkit/src/runtime/pi-runtime-checkpoint.test.ts packages/adapters/src/runtime/pi/pi-runtime-error.test.ts packages/adapters/src/runtime/pi/pi-runtime-transcript.test.ts
rtk pnpm checks
```

完整交易、权限、幂等、工具错误和租约测试在 PGlite 执行真实 SQL，不调用外部模型。正式云端模型与本轮逐步三角色交易证据见 `evidence/2026-12-07-formal/README.md`，自包含报告为同目录 `report.html`；自然语言评审量表见 `evals/transaction-v5.rubric.md`。此前本机模型验收保留在 `evidence/2026-12-07-agent/README.md`。

- 本轮实际使用 CloudBase AI `hy4-flash` 的原生工具调用，未用本机模型替代。连接按实际模型支持配置128K上下文、关闭思考；其他连接默认参数保留。已部署云函数和12份增量迁移，Web仍是本机预览。
- 工具概览与事项详情按需展开；详情保留最近8条共同消息、8条事件元数据及每个独立会话最近4条消息，完整审计记录仍在服务端和页面中。已完成服务不会把旧的“等待验收”进展当作当前待办提供给模型。
- 新素材使用私有 PG Storage，与旧 COS 并存。已支持文本正文读取；图片／PDF 正文解析尚未启用，工具会明确说明不能读取。
- 当前环境未开通 PG 实时订阅和后台推送。生产页面仍依赖写入回读、重新进入和焦点恢复；本机联调使用认证事件通知，不宣称生产推送已上线。
- 云端适配器不提供桌面 shell／电脑工具和上下文自动压缩，能力声明为不可用；原 zj-pa 入口仍保留原实现。
- 公网 Web 发布、实体微信设备、真实支付与真实交割均不在本轮验收内。分享仅包含当前已保存详情，排除私人对话与草稿。

## 总览知己

迁移 `014_overview_bot.sql` 为增量包装，保留原有业务 RPC；新增本人总览名称、公开摘要、请求回执和细粒度读取授权。`overview.js` 使用现有托管模型理解意图，后端校验领域、角色、城市、本人来源与开通状态后决定新建、接续或选择；客户端不能提交内部路由决策。已完成领域对话仅保存受控的话题枚举作为消息摘要，不把原文或私人记忆放入模型的默认总览上下文。

原文和记忆读取要求明确的来源、范围、当前会话与时限；单次授权使用后失效，撤销和过期由服务器验证。授权内容不写入总览历史和幂等回执。新建、选择与原话转交均有稳定回执，重复请求不重复建会话或发送。云端 JSON 空值可能被 SDK 转为 `{}`，读取路由回执必须检查结果类型。

离线权限回归：`rtk proxy node --test cloudbase/soulmate/tests/overview.test.mjs`。真实隔离账号联调：`rtk proxy node cloudbase/soulmate/review/overview.mjs`，会调用现有配置的模型并写入专用联调数据；原始记录只存忽略提交的 `.build/overview-release/`，语义输出用 `evals/overview-v1.rubric.md` 评审。界面与测试边界见 [总览验收报告](evidence/2026-12-11-overview-mini/README.md)。

## 上海地铁参考路线

在仓库根目录构建前，将 `METRO_DIAGRAM` 指向由 OpenStreetMap 上海数据提取的 ODbL 线路 JSON。原始资料和转换产物均留在仓库外或被忽略的构建目录。

```sh
rtk proxy node cloudbase/soulmate/scripts/prepare-metro.mjs "$METRO_DIAGRAM"
rtk proxy node cloudbase/soulmate/scripts/build-function.mjs
```

快照包含 city、source、license、copyright、imported、coordinates 和 lines。使用 Geofabrik 上海 PBF 的运营路线关系，按 stop 成员顺序提取，往返路线取一向，分支分开，环线去掉重复终点。只保留本地覆盖的连续车站，跳站快车不作为普通车。站点坐标转换为 GCJ-02，各线路包含 name、loop 和 stations 数组，每站为 [名称, 经度, 纬度]。数据适用 ODbL 1.0，路线面板提供署名和完整快照导出，导出不含用户查询。

HTTP 版本给第二条命令加 `--http`。两种构建共用输出目录，每次构建后检查 `cloudbase/soulmate/.build/function/build-info.json` 内的 `metro.json` 记录。更新快照需重新导入和构建。缺少 `.build/metro.json` 时不会沿用旧包里的线路，聊天不给出路线排序，详情仍可展示已核实的项目坐标。

按候选资料的参考站到目的站比较，换乘少优先，同等换乘看站数。地图连线仅示意途经车站，无实时班次、步行接驳或门到门耗时。不读取设备位置。发布前复核线路快照的使用范围和时效。
