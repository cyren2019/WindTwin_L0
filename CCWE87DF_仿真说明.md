# CCWE87DF 在线与离线仿真

CCWE87DF 已加入 WindTwin 机型栏，并设置为启动算例。单文件离线页面与本机后台复用同一模型、参数与可切换的求解器与步长（默认保持原工程的 `ode3` + 10 ms）。

## 离线运行

双击 `WindTwin_L0.html`。默认使用原工程的 `NHSWind01` 风序列。也可在「输入」选择「CSV 回放」，导入 `examples/CCWE87DF-commands.csv` 检查三支叶片的独立响应。支持单步、暂停、重跑、参数修改和最近 60 秒趋势导出。`examples/CCWE87DF.json` 可通过平台的整机 JSON 导入入口重复载入。

在 `WindTwin_L0` 文件夹运行下列命令，可以一次求解原工程的 200 秒算例并导出全程等间隔结果。

```powershell
node run_ccwe87df.cjs --output ccwe87df-result.csv
node run_ccwe87df.cjs --csv examples/CCWE87DF-commands.csv --seconds 30 --output ccwe87df-command-result.csv
node run_ccwe87df.cjs --solver ode4 --step-ms 5 --seconds 30 --output ccwe87df-ode4-5ms.csv
node run_ccwe87df.cjs --solver ode45 --rel-tol 1e-4 --seconds 30 --output ccwe87df-ode45.csv
```

回放支持两种格式。两列输入使用内置主控。六列输入使用已经下发给执行机构的桨距和发电机轴侧转矩指令，直接驱动执行机构。风速在采样点间线性插值，指令在相邻采样点之间保持。时间从 0 开始严格递增，最后一行之后保持末值。

```text
time_s,wind_ms
time_s,wind_ms,beta1_deg,beta2_deg,beta3_deg,torque_nm
```

## 本机在线运行

在本目录运行 `node server.cjs`，本机打开 [本机 WindTwin 页面](http://127.0.0.1:8877/)，局域网内其它计算机可打开启动日志列出的 `http://<本机局域网IP>:8877/`。后端线程按墙钟推进，关闭页面后仍持续计算。选用原模型风序列与 CSV 可进行在线回放。

实时输入模式由外部本机采集程序按序推送风速、三叶片最终桨距指令和机侧转矩指令。

1. 在页面中确认机型是 **CCWE87DF**，再选择 **在线实时输入**。
2. 在另一个终端运行示例，观察仿真时间、各桨角与有功功率。

```powershell
node send_ccwe87df.cjs --seconds 20
```

实际采集程序可将下列 JSON 以 `Content-Type: application/json` POST 到 `/input`。服务默认监听所有 IPv4 网卡，同源校验仅接受本机及局域网地址（设 `WT_HOST=127.0.0.1` 可恢复仅本机监听）。每个算例的 `seq` 从非负整数开始递增，响应 202 表示当前帧已接收。乱序和字段错误分别返回错误状态。超过 500 ms 未收到新帧时显示「输入断流」并冻结仿真时间。恢复推送时从保留状态继续，历史缺口留给调用方标记和处理。若重新开始一条记录，先点击「重跑」以清除会话序号和模型状态。

```json
{"seq": 0, "wind_ms": 12.0, "pitch_deg": [4.0, 4.0, 4.0], "torque_nm": 5500}
```

访问 [当前仿真状态](http://127.0.0.1:8877/state) 可读取仿真时间、求解器、各状态量、已使用的输入序号和调度统计。`/stream` 提供 SSE 状态流。当前实时模式使用本机到达时刻判断新鲜度，按 10 ms 周期使用最新有效帧。现场同机使用时，还需要把厂商接口的源时间戳、质量位、同步方式和现场失效策略接到采集适配器，再以同机台架验证。

## 模型对应关系

| 项目 | 实现 |
|---|---|
| 原始工程 | `CCWE87DF/WTG87MZ20150305.slx`，采用其中活动的 `ode3`、10 ms 配置。通过 ZIP/XML 和 v5 MAT 的数值数组静态提取，运行平台无需 MATLAB 或工程内的 Windows MEX |
| 气动 | 87 m 叶轮直径、1.225 kg/m³ 密度和 `CP87MZ` 原始 181 × 61 Cp 曲面。表内采用双线性插值，表外钳位并显示提示。三叶片以平均桨距进入集体气动表 |
| 传动 | 保留两个独立标幺转速、轴相对位置积分、原模型 (J_{t}=12, J_{g}=2.56, D=1.093, K=262.48) 与初始转速 0.7 pu。风轮与发电机速度换算基准分别为 17.4 rpm 与 1800 rpm，显示的基准比约为 103.45 |
| 执行机构 | 桨距一阶时间常数 0.4 s、内置桨距指令限速 7°/s。转矩一阶时间常数 0.5 s、内置转矩指令限速 750 N·m/s。外部模式接收限速后的最终指令 |
| 主控 | 按功率与转速分区移植内置变桨、转矩控制的主要逻辑。平台风况模式的变桨使用工程中的 `SimpleGain` 查表，保留抑制大桨距区域增益的作用。外部指令模式绕过内置控制 |
| 双馈有功 | 原工程电气执行机构以机侧转矩乘角速度计算总功率，功率基准 1.54 MW。平台依据理想转差关系导出定子和网侧支路的估计值，同步转速 1500 rpm 为可修改的初值，需要结合发电机铭牌核实。变流器电流、损耗和直流母线状态未在此次原模型移植中引入 |

初始状态、两个转速基准和低阶总有功都追溯到源文件。独立三叶片、越界表处理及分支功率是平台扩展。当前验证比较的是平台各入口及不同求解器/步长的结果。没有运行原 MATLAB 工程导出黄金曲线，因此未确认逐点 Simulink 等价或现场机组参数标定。

## 复验与结果

```powershell
node build.cjs
node checks/ccwe87df.cjs
node checks/routes.cjs --http
node run_ccwe87df.cjs --paced --seconds 60
```

- [200 秒离线时序](examples/CCWE87DF-offline-result.csv) 和 [离线计时](checks/ccwe87df-offline.json)。相同输入下，浏览器内核与 Node 内核逐秒轨迹一致。
- [数值核对](checks/ccwe87df-numerics.json)。默认 `ode3` + 10 ms 与 `ode45`（`rel_tol 1e-4`、`abs_tol 1e-6`，10 ms 帧内自适应）对比，最大发电机转速差 0.0504 rpm，最大平均桨距差 0.00184°，最大总有功差 0.025 kW。默认求解器输出与改动前逐位一致。
- 本机回环 HTTP 已验证后台定期计算、SSE 输出、在线帧序号、三叶片独立输入、断流冻结及恢复。原三种通用机型的 18 个回归算例全部通过。
- [Windows 60 秒节拍记录](checks/ccwe87df-pacing-windows.json)。6,000 步连续运行，求解和状态输出 P99 约 0.10 ms，计划释放到可用输出的 P99 约 16.21 ms，共 2,195 步超过 10 ms 截止时间。该记录反映 Windows 开发机的端到端节拍；目标 PREEMPT_RT 控制器及其 CODESYS 共载时序尚待实测。

若要从供应的原始数据重新生成查表与参数，在保持 `CCWE87DF` 和 `WindTwin_L0` 同级的工作区运行 `python WindTwin_L0/tools/extract_ccwe87df.py`，然后重建 HTML。生成文件保留各输入的 SHA-256，便于确认所用版本。
