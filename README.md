# WindTwin L0　机组装配与机理仿真参考原型

运行环境、依赖文件、启动命令和故障处理见 [启动说明与依赖清单](启动说明与依赖清单.md)。核心后台只使用 Node.js 内置模块，不需要安装 npm 第三方包。

## CCWE87DF 双馈风机

启动时默认载入 **CCWE87DF**。机型来自工作区的 `CCWE87DF/WTG87MZ20150305.slx`。保留了双质量传动链、原始 Cp 曲面、原始风速序列、桨距及转矩动态，并增加逐叶片输入和固定步长求解。高速双馈、永磁直驱和永磁半直驱模板也使用同一模型格式和求解内核。操作步骤、参数来源及验证边界见 [CCWE87DF 仿真说明](CCWE87DF_仿真说明.md)。

左侧「导入模型」支持整机与部件 JSON。「FMI 模块」提供 CCWE87DF 基准 FMI 2.0 CS 下载、FMU 导入预览及在线版原生试跑。「比例外形」按模型给出的米制尺寸显示叶轮扫掠范围和轮毂中心标高。详细说明见 [模型格式与导入](模型格式与导入.md) 和 [FMI 与比例外形](FMI与比例外形说明.md)。

| 方式 | 操作 |
|---|---|
| 单文件离线 | 双击 `WindTwin_L0.html`，使用原模型风序列，或选 `CSV 回放` 导入风速及指令 |
| 命令行离线 | `node run_ccwe87df.cjs --output ccwe87df.csv`，快速完成原模型 200 秒算例 |
| 本机/局域网在线 | 运行 `node server.cjs` 并用浏览器打开页面。后台可连续运行原始风序列或 CSV，也可选择 `在线实时输入` 接收数据推送；同一局域网内其它计算机可通过 `http://<本机局域网IP>:8877/` 访问 |
| 后台启停（多平台） | `node service.cjs start|stop|restart|status`，或 `npm run svc:start` / `svc:stop` / `svc:status`；同时支持管理 `modbus` 台架服务 |

## 多平台服务启停

`service.cjs` 使用 Node.js 管理后台进程，Windows、macOS、Linux 用法一致，PID 和日志保存在 `.run/`：

```bash
node service.cjs start              # 后台启动 server.cjs（默认监听 0.0.0.0:8877）
node service.cjs status             # 查看 server 与 modbus 状态
node service.cjs stop               # 停止在线服务
node service.cjs restart            # 重启
node service.cjs start --port 8878  # 指定端口
node service.cjs start modbus -- --wind-profile step --wind-lo 8 --wind-hi 14
node service.cjs stop modbus
```

也可以使用 npm 脚本：`npm run svc:start`、`svc:stop`、`svc:restart`、`svc:status`、`svc:modbus:start`、`svc:modbus:stop`。

## 通用机型模板

四种内置机型默认采用二维 Cp 查表、三叶片独立状态、双质量轴系、发电机与变流器低阶响应和 `ode3` + 10 ms；可在顶部切换固定求解器（`ode1`/`ode2`/`ode3`/`ode4`）、固定步长（50/20/10/5/2/1 ms）或 `ode45` 自适应步长，默认配置与旧模型保持不变。三个通用机型的柔性轴系参数是工程假设，来源随模型描述保存。模型转换技能位于 `skills/windtwin-model-converter`。

界面顶部提供 **L0 / L1 / L2** 整机复杂度预设，部件检查器的「模型内核」下拉可对传动链、齿轮箱、发电机、变流器单独切换内核：L0 为单质量刚体，L1 为默认两质量功率流模型，L2 包含三质量轴系、齿箱惯量/行星级啮合、DQ 发电机与直流母线变流器。L3（开关级/有限元/器件电热）不在本机框架范围内。内核、参数与组合约束见 [模型格式与导入](模型格式与导入.md)。

顶部 L0/L1/L2 旁另有「求解器」与「步长」下拉：固定步长同时决定积分、控制离散更新、输出、CSV/Modbus 与实时调度节拍，切换后按新配置重新校验并重跑；`ode45` 在 10 ms 控制帧内自适应积分，并在右侧参数区显示相对/绝对容差。页脚与状态报文全程累计计算耗时（平均/最大/最小）、端到端时长（平均/最大/最小）、超限次数与抖动（端到端完成延迟标准差），载入或重置时清零；离线非实时运行只统计计算耗时。细节、稳定边界与验收口径见 [模型格式与导入](模型格式与导入.md) 和 [ADR-0002](docs/adr/0002-selectable-solvers-and-step-sizes.md)。

## 立即操作

双击 `WindTwin_L0.html` 即可离线运行，无须安装依赖。切换到通用机型后，示例风况在第 5 秒从 8 m/s 变为 14 m/s。可以先进入“系统组装”，再选择发电机，观察双馈转子支路方向。切走离线页面会自动暂停，回到页面点“运行”继续。

在模块库中选择部件，右边调整参数，点“应用并重跑”。“另存参数集”保存在当前会话。需要留存时用“导出模块”或“导出整机 JSON”。当前时序 CSV 取自页面收到的最近 60 秒快照，仅适合作图。完整设计、方程、校核结果和一周排期见同目录 `WindTwin_一周设计方案.md`。

## 后台持续运行

已在 Windows 的 Node.js v24.22.2 下运行模型、工作线程及处理器检查，使用 Node 内置模块，不用 npm 安装。将整个文件夹解压，在这里打开终端。

```powershell
node server.cjs
```

本机用浏览器打开 [本机仿真界面](http://127.0.0.1:8877/)，右上角应显示“本机后端 · 独立运行”。通过 [当前状态](http://127.0.0.1:8877/state) 查看 JSON。关闭网页 10 秒后重开，仿真时间应继续增加。关闭终端或按 Ctrl+C 停止后台。打开多个标签页会控制同一实例。

服务默认监听 `0.0.0.0`，启动日志和 `node service.cjs status` 会列出本机局域网访问地址（例如 `http://192.168.50.52:8877/`）；同一局域网内的其它计算机在浏览器打开该地址即可访问同一实例。若其它计算机打不开，先在 Windows 防火墙放行 Node.js 或 TCP 8877 入站规则，并确认两台计算机连通。仅允许本机访问时可设置 `WT_HOST=127.0.0.1`。接口没有登录认证，只应在可信局域网使用，或通过防火墙限制来源地址。

若 8877 已有程序占用，可在 PowerShell 先设置 `$env:WT_PORT=8878` 再运行，用浏览器打开对应端口。可用 `node checks/routes.cjs --http` 复验真实回环 HTTP。

## Modbus TCP 台架闭环

已实现 PLC Client、WindTwin Server 的首轮 Modbus TCP 接口。独立进程用 CCWE87DF 的双质量模型验证已并网后的变桨与转矩闭环，通信层接收 FC16 写 16 个保持寄存器，发布 FC04 读 24 个输入寄存器。模型默认按 10 ms 步进（切换求解器/步长时节拍随之改变），断流、失序和无效帧会冻结模型并在反馈中给出质量位和故障码。寄存器偏移、默认枚举、缩放、会话规则与实测结果见 [Modbus TCP 接口说明](Modbus_TCP接口说明.md)。

```powershell
node modbus-server.cjs --port 1502 --wind-profile step --wind-lo 8 --wind-hi 14 --warmup-s 180
node tools/modbus-bench-client.cjs --port 1502 --seconds 18
node checks/modbus.cjs
```

`node server.cjs` 默认以内置控制器运行且不开放 Modbus 端口。打开页面，在“主控策略”中选择“外部 Modbus”，填写监听地址、端口、Unit ID 和指令超时，再点“应用并重置”，后台会动态启停监听器并把会话状态推送到页面。整机 JSON 会保存这组设置，导入时一并恢复。离线 HTML 可以查看和导出外部配置，实际运行外部 Modbus 需使用本机后台。六列指令 CSV 和本机实时输入是专用外部通道，启用时自动停止 Modbus。

`WT_MODBUS_HOST`、`WT_MODBUS_PORT`、`WT_MODBUS_UNIT_ID` 和 `WT_MODBUS_STALE_MS` 仅作为后台首次载入 CCWE87DF 时的初始值，存在 `WT_MODBUS_PORT` 时首次进入外部模式。首版位定义和 PLC 状态枚举仍集中在 `config/modbus-profile.v1.json`，接入真实 CODESYS 前按现场点表核定。

## 修改和复现

| 路径 | 用途 |
|---|---|
| `src/model-format.cjs` | v2 整机与部件、参数单位和跨基准换算、v1 迁移与校验 |
| `src/engine.cjs` | 算例输入、兼容入口与公共模型调度 |
| `src/ccwe87df.cjs` | 公共双质量、二维 Cp 查表、控制器、三叶片与可选求解器（含自适应 `ode45`） |
| `src/ccwe87df-data.cjs` | 从原始 SLX 与数值 MAT 提取的参数、表格和来源标识 |
| `src/session.cjs` | 墙钟调度、单步、暂停、迟到统计 |
| `src/modbus-*.cjs` | 寄存器契约、模型桥接、动态服务管理、TCP Server 与最小 Client |
| `src/workspace.html` 和 `src/view.js` | 页面样式、剖面、装配、信号与参数操作 |
| `server.cjs` | 后台独立线程、命令接口和 SSE 快照 |
| `modbus-server.cjs`、`tools/modbus-bench-client.cjs` | 独立 CCWE87DF 台架 Server 与闭环参考 PLC |
| `codesys/modbus-register-map.csv` | CODESYS I/O 映射字段清单 |
| `examples` | 四套整机、慢变桨部件、外部指令回放和独立导入演示 |
| `checks` | 数值回归、路由检查、加速长时计算和墙钟测试 |

修改源代码后执行 `node build.cjs` 更新离线文件，之后再重启已运行的后台。四组检查相互独立。

```powershell
node checks/verify.cjs
node checks/routes.cjs --http
node checks/model-import.cjs
node checks/control-config.cjs
node checks/solvers.cjs
node checks/longrun.cjs
node checks/timing.cjs 60
node checks/modbus.cjs
```

`checks/results.json`、`checks/longrun-example.json`、`checks/timing-example.json` 为旧版留档。默认 `ode3` + 10 ms 的数值结果保持逐位不变；`checks/solvers.cjs` 以紧容差 `ode45` 为参考验证固定求解器随步长收敛，并覆盖步长/求解器校验、稳定边界、指标累计与清零、CLI 与页面控件。固定步长会同时改变控制离散周期，跨步长对照时需留意这一点。墙钟检查会实际运行约 60 秒。前端计算耗时不包含等待、推送、网络或绘制时间。

四种机型均支持两列风速回放和六列逐叶片与转矩指令回放。允许的输入风速为 2～45 m/s，各模型实际有效工况取决于自身气动表和来源资料。风速在行间插值，外部控制指令保持到下一行，回放结束后保持末值。

## 当前边界

- 支持 v2 整机和部件导入、槽位装配，以及 v1 配置迁移。机舱是可交互的矢量剖面。新物理内核和自由端口连接需要独立开发。
- 风轮和电气模型适用于概念演示。默认参数未做现场辨识，示例对照不代表真实故障诊断能力。
- 仅覆盖并网发电段。无启停保护、短路、电磁暂态、结构载荷或高频声振计算。Modbus 台架已在本机回环验证，尚未接入真实 CODESYS 或进行目标控制器硬实时认证，禁止直接用于实机闭环。
