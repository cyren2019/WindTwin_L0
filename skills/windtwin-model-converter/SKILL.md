---
name: windtwin-model-converter
description: 将其它风机整机或部件的工程模型、参数与气动表转换为 WindTwin v2 可导入模型，并验证装配和求解。用于 WindTwin 机型迁移、部件替换、Simulink 或 OpenFAST 参数提取、Cp 表映射及旧版 WindTwin 文件升级。原生 FMU 的端口检查和参数等效转换属于不同流程。
---

# WindTwin 模型转换

使用平台的真实模型校验器生成 `windtwin.plant` 整机或 `windtwin.component` 部件，版本为 2。优先找到工作区里的 `WindTwin_L0/tools/model-tool.cjs`。从其它目录调用时，用本技能的 `scripts/windtwin-model.cjs --platform 平台目录`。

1. **识别输入与交付层级。** 先确认拓扑、所需部件、运行工况和来源。旧版 WindTwin JSON 使用 `convert` 迁移。源工程、数值表和 FMU 的处理边界见 [来源映射](references/source-mapping.md)。
2. **填充有来源的模型描述。** 用 `convert CCWE87DF` 或 `convert DF`、`DD`、`MS` 导出可用模板，按目标拓扑选择。新版整机覆盖 Cp 查表、三叶片独立变桨、双质量轴系、传动比、发电机、变流器与内置或外部控制。保持来源、推导量与假设可追溯。缺失的实机量用具体待核项说明，示例模板明确标为工程假设。
3. **调用同一套转换与校验。** `convert --cp` 读入 `tsr,pitch_deg,cp` 矩形长表，`--shaft-si` 换算低速轴刚度、阻尼与两侧各自的惯量。用 `component` 导出部件，用 `assemble` 校验替换后的整机兼容性。字段与当前格式以平台的 `模型格式与导入.md`、`schemas/windtwin-model-v2.schema.json` 和 `describe` 输出为准。
4. **验证并交付。** 给出可导入的 JSON、来源与适用工况，以及 `probe` 结果。部件在适配整机上装配后验证。数值收敛对照和与原模型的轨迹对照分别记录。缺少原始轨迹时，报告当前实际完成的验证范围。

典型调用从平台目录执行：

```powershell
node tools/model-tool.cjs convert turbine-source.json --cp turbine-cp.csv --shaft-si shaft.json --output turbine-v2.json
node tools/model-tool.cjs component turbine-v2.json pitch --output pitch-v2.json
node tools/model-tool.cjs assemble DF pitch-v2.json --output df-with-pitch.json
node tools/model-tool.cjs probe turbine-v2.json --seconds 60
```
