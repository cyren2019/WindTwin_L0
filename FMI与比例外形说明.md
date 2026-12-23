# CCWE87DF 的 FMI 模块与比例外形

## 平台内操作

在机型栏选择 **CCWE87DF**。左侧「FMI 模块」可下载当前模块或整机 FMU。模块跟随右侧检查器选择。整机使用最终桨距和转矩指令作为输入，适用于外部主控、回放或协同仿真。

| 平台部件 | FMI 2.0 Co-Simulation 包 |
|---|---|
| 整机 | `CCWE87DF.fmu` |
| 风轮气动 | `CCWE87DF_Aero.fmu` |
| 三支变桨执行机构 | `CCWE87DF_Pitch.fmu` |
| 传动链与齿轮箱 | `CCWE87DF_Drivetrain.fmu` |
| 双馈发电机与变流器 | `CCWE87DF_DFIG.fmu` |

「导入 FMU」在浏览器内读取模型说明和端口列表，可用于检查第三方 FMU 的版本、接口类型、平台、输入和输出。导入预览只读取 XML。用 `node server.cjs` 启动在线版后，可选择带 FMI 的部件并使用「试跑 FMU · 1 s」，后台会用 Python 3 加载交付的本机动态库完成 100 步并显示输出。离线页面可以下载和预览 FMU。原生执行由本机工具完成。

平台在线演示主控继续使用原有 JavaScript 模型。整机 FMU 直接接收外部最终指令。导出的 FMU 使用交付包里的基准参数，当前页面的临时参数调整可在支持 FMI 的运行器中按包内参数名设置。

## 可执行包及调用方式

交付包位于 `fmi/packages`。均包含 `modelDescription.xml`、Windows x86-64 的 `binaries/win64/*.dll`、Linux x86-64 的 `binaries/linux64/*.so`，以及 C 源码、FMI 头文件和 Simulink 来源校验值。采用 [FMI 2.0 Co-Simulation](https://fmi-standard.org/assets/releases/FMI_for_ModelExchange_and_CoSimulation_v2.0.pdf)，模块内部实现求解器。建议通信步长为 10 ms。定子与变流支路有功为理想转差估计，直流母线、电流波形和开关级动态未建模。

在 `WindTwin_L0` 目录执行下列命令。Python 运行器使用标准库。通过 `--trusted` 运行已知来源的 FMU 时，会加载包内本机动态库。

```powershell
python fmi/run_fmu.py fmi/packages/CCWE87DF.fmu --inspect
python fmi/run_fmu.py fmi/packages/CCWE87DF.fmu --trusted --seconds 10 --set wind_ms=12 --set torque_cmd_nm=5500 --output ccwe87df-fmi.csv
python fmi/run_fmu.py fmi/packages/CCWE87DF_Pitch.fmu --trusted --seconds 2 --set beta2_cmd_deg=6 --paced
```

使用 `--input` 可传入以 `time_s` 开头、其他列使用模型输入端口名的 CSV。输入在通信步之间保持。从浏览器原有六列回放转用整机 FMU 时，指令列依次改名为 `beta1_cmd_deg,beta2_cmd_deg,beta3_cmd_deg,torque_cmd_nm`，风速列继续使用 `wind_ms`。FMI 中功率统一为 W，角度为度，转矩为 N·m。

这个版本运行带对应平台二进制、使用标量 Real 输入输出的 FMI 2.0 CS 包。平台界面可预览其他类型的 FMU。需要运行第三方 FMU 时，可用本机命令行运行器或其他合适的 FMI 工具。

重新构建可用 `python fmi/build_fmus.py --zig <Zig可执行文件路径>`，然后执行 `node build.cjs` 更新单文件页面。Windows 和 Linux 的默认构建目标都是 x86-64。交付的内置 FMU 参数来自原模型提取表。源 Simulink 工程的逐点对照、目标控制器运行和 CODESYS 共载指标需独立验收。

## 比例外形

「比例外形」采用风轮正视投影。叶轮直径来自 Simulink 模型的 87 m 叶轮，轮毂高度默认采用公开报道中曹洼同型号机组的 70 m，可在页面按首台机组资料修改。两个尺寸和 20 m 比例尺共用一个比例。按默认尺寸，理论扫掠上下缘为 113.5 m 和 26.5 m。[曹洼同型号机组工程尺寸来源](https://www.sohu.com/a/921795414_121332524)

机舱三维外廓、塔筒各段直径、轮毂形状及叶片弦长和扭角缺少实物尺寸资料，图中轮廓标为示意。机舱透视和系统组装视图用于查看部件与连接；正视投影用于查看已确认尺寸的比例。

## 复验

```powershell
node checks/geometry.cjs
python checks/fmi_check.py
python checks/fmi_check.py --fmpy
```

`--fmpy` 需要已安装的 FMPy，用于额外执行独立 XML 检查和动态仿真。数值核对对整机 FMU 与 JavaScript 模型使用同一份外部指令，对照 30 秒、3,000 步的输出。[FMI 本轮验证记录](checks/fmi-results.json)
