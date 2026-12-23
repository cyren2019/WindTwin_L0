"""Extract named numeric fixtures and model parameters without loading Simulink."""

import hashlib
import json
import math
import re
import struct
import xml.etree.ElementTree as ET
import zipfile
import zlib
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / "CCWE87DF"
OUT = ROOT / "WindTwin_L0" / "src" / "ccwe87df-data.cjs"


def element(data, offset):
    tag, count = struct.unpack_from("<II", data, offset)
    if tag >> 16:
        size = tag >> 16
        if size > 4:
            raise ValueError("Invalid small MAT element")
        return tag & 65535, data[offset + 4:offset + 4 + size], offset + 8
    start, end = offset + 8, offset + 8 + count
    if end > len(data):
        raise ValueError("Truncated MAT element")
    return tag, data[start:end], end if tag == 15 else (end + 7) & ~7


def named_matrix(path, name, shape):
    data = path.read_bytes()
    if not data.startswith(b"MATLAB 5.0 MAT-file") or data[126:128] != b"IM":
        raise ValueError(f"{path.name} is not a little-endian v5 MAT file")
    kind, body, end = element(data, 128)
    if end != len(data):
        raise ValueError(f"{path.name} must contain exactly one variable")
    if kind == 15:
        decompressor = zlib.decompressobj()
        inflated = decompressor.decompress(body, 1024 * 1024)
        if not decompressor.eof or decompressor.unused_data:
            raise ValueError(f"Unexpected compressed payload in {path.name}")
        kind, body, end = element(inflated, 0)
    if kind != 14:
        raise ValueError(f"Expected a matrix in {path.name}")
    tf, flags, cursor = element(body, 0)
    td, dims_bytes, cursor = element(body, cursor)
    tn, var, cursor = element(body, cursor)
    tp, raw, cursor = element(body, cursor)
    rows, cols = struct.unpack("<ii", dims_bytes)
    if (
        (tf, td, tn, tp) != (6, 5, 1, 9)
        or struct.unpack_from("<I", flags)[0] != 6
        or (rows, cols) != shape
        or var != name.encode("ascii")
        or cursor != len(body)
    ):
        raise ValueError(f"Unexpected type, size or name in {path.name}")
    values = struct.unpack(f"<{rows * cols}d", raw)
    if not all(map(math.isfinite, values)):
        raise ValueError(f"Nonfinite values in {path.name}")
    return [[values[col * rows + row] for col in range(cols)] for row in range(rows)]


def params(node):
    return {p.get("Name"): p.text for p in node.findall("P")}


def block(system, name, kind=None):
    return next(
        b for b in system.findall("Block")
        if b.get("Name") == name and (kind is None or b.get("BlockType") == kind)
    )


def scalar(system, name, key="Value"):
    value = params(block(system, name))[key]
    return float(value)


def denominator(system, name):
    value = params(block(system, name, "TransferFcn"))["Denominator"]
    return float(re.fullmatch(r"\[([\d.]+) 1\]", value).group(1))


def extract():
    slx = SOURCE / "WTG87MZ20150305.slx"
    cp_path = SOURCE / "MZ87CPVALUE.mat"
    wind_path = SOURCE / "NHSWind01.mat"
    gain_path = SOURCE / "SimpleG.mat"
    cp = named_matrix(cp_path, "CP87MZ", (182, 62))
    wind = named_matrix(wind_path, "NHSWind", (2, 9000))
    gain = named_matrix(gain_path, "SimpleGain", (22, 2))
    with zipfile.ZipFile(slx) as archive:
        model = ET.fromstring(archive.read("simulink/blockdiagram.xml")).find("Model")
    system = model.find("System")
    rotor = block(system, "D87Rotor").find("System")
    torque = block(system, "TorqueController").find("System")
    speed_regulator = block(torque, "wyqTorqueControl").find("System")
    pitch = block(system, "Pitching System").find("System")
    pitch_control = block(pitch, "wPitchControl").find("System")
    actuator = block(system, "C Actuator").find("System")
    shaft_mask = block(system, "Power Train").find("Object/Array")
    shaft = {params(x)["Name"]: float(params(x)["Value"]) for x in shaft_mask}
    rotor_expr = params(block(rotor, "WindPower"))["Expr"]
    rho, diameter = map(float, re.search(r"0\.5\*([\d.]+)\*pi\*\(([\d.]+)/2\)", rotor_expr).groups())
    active = next(x for x in model.iter("Object") if x.get("PropName") == "ActiveConfigurationSet")
    config = next(
        x for x in model.iter("Object")
        if x.get("ObjectID") == active.get("ObjectID") and x.get("Reference") != "true"
    )
    solver = next(x for x in config.iter("Object") if x.get("ClassName") == "Simulink.SolverCC")
    fixed_step = params(solver)["FixedStep"]
    numerator, divisor = map(float, fixed_step.split("/"))
    assert params(solver)["Solver"] == "ode3"
    assert params(block(system, "From File"))["FileName"] == wind_path.name
    rotor_rpm = scalar(system, "PU2Rad", "Gain")
    generator_rpm = scalar(system, "PU2rpm", "Gain")
    data = {
        "source": {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in (slx, cp_path, wind_path, gain_path)},
        "step": numerator / divisor,
        "stop": float(params(solver)["StopTime"]),
        "params": {
            "R": diameter / 2, "rho": rho, "rated": scalar(actuator, "Pnom") / 1e6,
            "Jtwtg": shaft["Jtwtg"], "Jtgen": shaft["Jtgen"],
            "Dsh": shaft["Dsh"], "Ksh": shaft["Ksh"], "Winit": shaft["Winit"],
            "rotorRpm": rotor_rpm, "genRpm": generator_rpm,
            "tauB": denominator(pitch, "Pitch Actuator"),
            "rate": scalar(pitch_control, "Rate Limiter", "RisingSlewLimit"),
            "tauT": denominator(actuator, "C Actuator"),
            "torqueRate": scalar(speed_regulator, "Rate Limiter ", "RisingSlewLimit"),
            "torqueMax": scalar(speed_regulator, "0-inf", "UpperLimit"),
            "lowRpm": scalar(torque, "LowSpeedSP"), "highRpm": scalar(torque, "HighSpeedSP"),
            "kopt": scalar(torque, "Kopt"), "minPitch": scalar(torque, "minPitch"),
            "kp": scalar(pitch_control, "P_Gain", "Gain"),
            "ki": scalar(pitch_control, "I_Gain", "Gain"),
            "kd": scalar(pitch_control, "D_Gain", "Gain"),
        },
        "lambda": [r[0] for r in cp[1:]], "beta": cp[0][1:],
        "cp": [r[1:] for r in cp[1:]],
        "wind": list(zip(*wind, strict=True)),
        "pitchGain": gain,
    }
    for axis in (data["lambda"], data["beta"], wind[0]):
        if not all(a < b for a, b in zip(axis, axis[1:])):
            raise ValueError("Table coordinates must be strictly increasing")
    payload = json.dumps(data, ensure_ascii=True, separators=(",", ":"), allow_nan=False)
    OUT.write_text(
        "'use strict';\n"
        "// Generated by tools/extract_ccwe87df.py from numeric arrays and SLX XML.\n"
        f"const CCWE87DF_DATA = {payload};\n"
        "if (typeof module !== 'undefined') module.exports = CCWE87DF_DATA;\n",
        encoding="utf-8",
    )
    print(f"{OUT.name}: {len(data['lambda'])} × {len(data['beta'])} Cp, {len(data['wind'])} wind records")


if __name__ == "__main__":
    extract()
