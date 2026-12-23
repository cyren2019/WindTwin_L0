"""Build FMI 2.0 Co-Simulation archives for the CCWE87DF model and its modules."""

import argparse
import base64
import hashlib
import json
import math
import os
import re
import subprocess
import tempfile
import uuid
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path


HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
TARGETS = {
    "win64": ("x86_64-windows-gnu", ".dll"),
    "linux64": ("x86_64-linux-gnu.2.17", ".so"),
}
DATA = json.loads(re.search(
    r"const CCWE87DF_DATA = (\{[^\n]+\});",
    (ROOT / "src/ccwe87df-data.cjs").read_text(encoding="utf-8"),
).group(1))

# value reference, name, unit, causality, default, minimum, maximum
def inp(ref, name, unit, start, lo, hi):
    return ref, name, unit, "input", start, lo, hi


def out(ref, name, unit):
    return ref, name, unit, "output", None, None, None


def par(ref, name, unit, start, lo, hi):
    return ref, name, unit, "parameter", start, lo, hi


P = DATA["params"]
WIND = inp(0, "wind_ms", "m/s", 12, 3, 25)
PITCH_IN = tuple(inp(i, f"beta{i}_cmd_deg", "deg", 0, -5, 90) for i in range(1, 4))
T_CMD = inp(4, "torque_cmd_nm", "N.m", 0, 0, 12000)
ROTOR_SPEED = inp(5, "rotor_rpm", "rpm", 17.4 * .7, .1, 120)
PITCH_ACT = tuple(inp(5+i, f"beta{i}_deg", "deg", 0, -5, 90) for i in range(1, 4))
MECH_P = inp(9, "aero_power_w", "W", 0, -1e8, 1e8)
ELEC_T = inp(10, "torque_nm", "N.m", 0, 0, 12000)
GEN_SPEED = inp(11, "gen_rpm", "rpm", 1260, 1, 4000)

SPEEDS = (out(16, "rotor_rpm", "rpm"), out(17, "gen_rpm", "rpm"))
PITCH_OUT = tuple(out(17+i, f"beta{i}_deg", "deg") for i in range(1, 4))
AERO_OUT = (out(22, "aero_power_w", "W"), out(26, "cp", "1"), out(27, "tsr", "1"))
ELEC_OUT = (
    out(21, "torque_nm", "N.m"), out(23, "estimated_stator_w", "W"), out(24, "estimated_branch_w", "W"),
    out(25, "total_power_w", "W"), out(29, "slip", "1"),
)
SHAFT_OUT = out(28, "shaft_torque_nm", "N.m")

AERO_PAR = (
    par(40, "radius_m", "m", P["R"], 35, 55), par(41, "air_density", "kg/m3", P["rho"], .9, 1.4),
)
SHAFT_PAR = (
    par(42, "rotor_base_rpm", "rpm", P["rotorRpm"], 10, 25),
    par(43, "gen_base_rpm", "rpm", P["genRpm"], 1400, 2200),
    par(45, "power_base_w", "W", P["rated"] * 1e6, 1.2e6, 2e6),
    par(46, "rotor_inertia_pu_s", "s", P["Jtwtg"], 4, 30),
    par(47, "gen_inertia_pu_s", "s", P["Jtgen"], .8, 12),
    par(48, "shaft_damping_pu", "1", P["Dsh"], 0, 10),
    par(49, "shaft_stiffness_pu_per_s", "1/s", P["Ksh"], 50, 600),
    par(50, "initial_speed_pu", "1", P["Winit"], .5, 1.1),
)
PITCH_PAR = (par(51, "pitch_tau_s", "s", P["tauB"], .1, 2),)
DFIG_PAR = (
    par(44, "sync_gen_rpm", "rpm", 1500, 800, 1900),
    par(52, "torque_tau_s", "s", P["tauT"], .05, 2),
    par(53, "max_torque_nm", "N.m", P["torqueMax"], 6000, 12000),
)
MODELS = {
    "CCWE87DF": (
        0, "CCWE87DF turbine driven by final pitch and generator torque commands",
        (WIND, *PITCH_IN, T_CMD), (*SPEEDS, *PITCH_OUT, *AERO_OUT, *ELEC_OUT, SHAFT_OUT),
        (*AERO_PAR, *SHAFT_PAR, *PITCH_PAR, *DFIG_PAR), ("unit",),
    ),
    "CCWE87DF_Aero": (
        1, "CCWE87DF collective aerodynamic lookup",
        (WIND, ROTOR_SPEED, *PITCH_ACT), AERO_OUT, AERO_PAR, ("aero",),
    ),
    "CCWE87DF_Pitch": (
        2, "CCWE87DF three independent pitch actuators",
        PITCH_IN, PITCH_OUT, PITCH_PAR, ("pitch",),
    ),
    "CCWE87DF_Drivetrain": (
        3, "CCWE87DF elastic two-mass drivetrain",
        (MECH_P, ELEC_T), (*SPEEDS, SHAFT_OUT), SHAFT_PAR, ("shaft", "gear"),
    ),
    "CCWE87DF_DFIG": (
        4, "CCWE87DF torque response and ideal signed active power split",
        (T_CMD, GEN_SPEED), ELEC_OUT, DFIG_PAR, ("gen", "conv"),
    ),
}
ALL_VARS = {x[0]: x for spec in MODELS.values() for group in spec[2:5] for x in group}
UNITS = {
    "1": {}, "m": {"m": "1"}, "s": {"s": "1"}, "1/s": {"s": "-1"},
    "m/s": {"m": "1", "s": "-1"}, "kg/m3": {"kg": "1", "m": "-3"},
    "W": {"kg": "1", "m": "2", "s": "-3"}, "N.m": {"kg": "1", "m": "2", "s": "-2"},
    "deg": {"rad": "1", "factor": str(math.pi/180)}, "rpm": {"rad": "1", "s": "-1", "factor": str(math.pi/30)},
}


def description(name, guid, spec):
    _, desc, ins, outs, pars, _ = spec
    vars_in_xml = (*ins, *outs, *pars)
    root = ET.Element("fmiModelDescription", fmiVersion="2.0", modelName=name, guid=guid,
                      description=desc, generationTool="WindTwin", variableNamingConvention="flat",
                      numberOfEventIndicators="0")
    cs = ET.SubElement(root, "CoSimulation", modelIdentifier=name, canHandleVariableCommunicationStepSize="true")
    sources = ET.SubElement(cs, "SourceFiles")
    ET.SubElement(sources, "File", name="ccwe87df_fmi.c")
    definitions = ET.SubElement(root, "UnitDefinitions")
    for unit in sorted({v[2] for v in vars_in_xml}):
        ET.SubElement(ET.SubElement(definitions, "Unit", name=unit), "BaseUnit", **UNITS[unit])
    ET.SubElement(root, "DefaultExperiment", startTime="0", stopTime="200", stepSize="0.01")
    variables = ET.SubElement(root, "ModelVariables")
    for ref, var, unit, causality, start, lo, hi in vars_in_xml:
        s = ET.SubElement(variables, "ScalarVariable", name=var, valueReference=str(ref), causality=causality,
                          variability="fixed" if causality == "parameter" else "continuous")
        if causality == "output":
            s.set("initial", "calculated")
        real = ET.SubElement(s, "Real", unit=unit)
        if start is not None:
            real.attrib.update(start=str(start), min=str(lo), max=str(hi))
    struct = ET.SubElement(root, "ModelStructure")
    for kind in ("Outputs", "InitialUnknowns"):
        group = ET.SubElement(struct, kind)
        for i in range(len(ins)+1, len(ins)+len(outs)+1):
            ET.SubElement(group, "Unknown", index=str(i))
    ET.indent(root, space="  ")
    return ET.tostring(root, encoding="utf-8", xml_declaration=True)


def numeric_array(name, values, c_type="double"):
    return f"static const {c_type} {name}[{len(values)}] = {{" + ",".join(map(str, values)) + "};\n"


def header(spec, guid):
    kind, _, ins, outs, pars, _ = spec
    selected = {v[0]: v for v in (*ins, *outs, *pars)}
    by_kind = {"input": 1, "output": 2, "parameter": 3}
    ranges = [[0] * 64 for _ in range(4)]
    for ref, v in ALL_VARS.items():
        if v[4] is not None:
            ranges[0][ref], ranges[1][ref], ranges[2][ref] = v[4:7]
        if ref in selected:
            ranges[3][ref] = by_kind[v[3]]
    out_lines = [f"#define MODEL_KIND {kind}\n#define MODEL_GUID \"{guid}\"\n",
                 f"#define TSR_COUNT {len(DATA['lambda'])}\n#define BETA_COUNT {len(DATA['beta'])}\n"]
    for idx, name in enumerate(("defaults", "minimum", "maximum", "access_type")):
        out_lines.append(numeric_array(name, ranges[idx], "unsigned char" if idx == 3 else "double"))
    out_lines.append(numeric_array("tsr_axis", DATA["lambda"]))
    out_lines.append(numeric_array("beta_axis", DATA["beta"]))
    out_lines.append("static const double cp_table[TSR_COUNT][BETA_COUNT] = {\n")
    out_lines.extend("{" + ",".join(map(str, row)) + "},\n" for row in DATA["cp"])
    out_lines.append("};\n")
    return "".join(out_lines)


def build(zig, platforms):
    packages = HERE / "packages"
    packages.mkdir(exist_ok=True)
    entries = []
    with tempfile.TemporaryDirectory(prefix="fmu-build-", dir=HERE) as scratch:
        tmp = Path(scratch)
        env = dict(os.environ, TMP=str(tmp), TEMP=str(tmp),
                   ZIG_GLOBAL_CACHE_DIR=str(tmp/"zig-global"), ZIG_LOCAL_CACHE_DIR=str(tmp/"zig-local"))
        for name, spec in MODELS.items():
            fingerprint = hashlib.sha256(
                (HERE/"ccwe87df_fmi.c").read_bytes() + (ROOT/"src/ccwe87df-data.cjs").read_bytes() +
                repr(spec).encode("ascii")
            ).hexdigest()
            guid = "{" + str(uuid.uuid5(uuid.NAMESPACE_URL, f"windtwin:{name}:{fingerprint}")) + "}"
            model_header = header(spec, guid)
            (tmp / "model_data.h").write_text(model_header, encoding="ascii")
            path = packages / (name + ".fmu")
            binaries = []
            for platform in platforms:
                target, suffix = TARGETS[platform]
                lib = tmp / (name + suffix)
                subprocess.run([zig, "cc", "-target", target, "-shared", "-O2", "-s", "-std=c11",
                                str(HERE/"ccwe87df_fmi.c"), "-I", str(HERE/"include"), "-I", str(tmp),
                                "-o", str(lib), "-lc", "-lm"], check=True, env=env, cwd=tmp)
                binaries.append((f"binaries/{platform}/{lib.name}", lib))
            with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
                z.writestr("modelDescription.xml", description(name, guid, spec))
                for archive, lib in binaries:
                    z.write(lib, archive)
                z.write(HERE / "ccwe87df_fmi.c", "sources/ccwe87df_fmi.c")
                z.writestr("sources/model_data.h", model_header)
                for h in sorted((HERE/"include").glob("*.h")):
                    z.write(h, f"sources/include/{h.name}")
                z.writestr("resources/source-model.json", json.dumps(DATA["source"], indent=2))
                z.writestr("documentation/readme.txt",
                           "WindTwin FMI 2.0 Co-Simulation, solver ode3, reference communication step 0.01 s.\n"
                           "Inputs use final pitch commands and generator-shaft torque. The whole-turbine FMU is open loop.\n"
                           "Electrical branch powers are ideal estimates. The default 1500 rpm synchronous speed is configurable.\n"
                           "Build with a C11 compiler from sources/ccwe87df_fmi.c, adding sources/ and sources/include/ to includes.\n")
            content = path.read_bytes()
            entries.append({"file": path.name, "name": name, "slots": spec[-1], "platforms": platforms,
                            "base64": base64.b64encode(content).decode("ascii")})
            print(f"{path.name}: {', '.join(platforms)} ({len(content):,} bytes)", flush=True)
    (ROOT/"src/fmi-packages.js").write_text(
        "'use strict';\n// Generated by fmi/build_fmus.py.\nconst windTwinFmuPackages = " +
        json.dumps(entries, separators=(",", ":"), ensure_ascii=True) + ";\n", encoding="ascii")


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--zig", default="zig", help="Path to Zig executable")
    cli.add_argument("--platform", action="append", choices=TARGETS)
    a = cli.parse_args()
    build(a.zig, tuple(dict.fromkeys(a.platform or TARGETS)))
