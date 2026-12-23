"""Verify packaged FMI interfaces, binary architecture and open-loop numerical parity."""

import argparse
import json
import struct
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "fmi"))
from run_fmu import CoSimulation, describe

PACKAGE_DIR = ROOT / "fmi/packages"
KEYS = (
    "rotor_rpm", "gen_rpm", "beta1_deg", "beta2_deg", "beta3_deg", "torque_nm",
    "aero_power_w", "estimated_stator_w", "estimated_branch_w", "total_power_w", "shaft_torque_nm", "cp", "tsr", "slip",
)


def verify_binary(archive, name):
    pe = archive.read(f"binaries/win64/{name}.dll")
    elf = archive.read(f"binaries/linux64/{name}.so")
    pe_offset = struct.unpack_from("<I", pe, 60)[0]
    assert pe[:2] == b"MZ" and pe[pe_offset:pe_offset+4] == b"PE\0\0"
    assert struct.unpack_from("<H", pe, pe_offset+4)[0] == 0x8664
    assert elf[:6] == b"\x7fELF\x02\x01" and struct.unpack_from("<H", elf, 18)[0] == 62


def loopback_consistency(path, descriptor):
    javascript = r"""
const WT=require('./src/engine.cjs'),fs=require('node:fs');
const c=WT.defaults('CCWE87DF');
c.wind={...c.wind,mode:'csv',rows:WT.parseCsv(fs.readFileSync('examples/CCWE87DF-commands.csv','utf8'))};
const r=new WT.Run(c);
const trace=[];
for(let k=0;k<3000;k++){
  r.step();
  const s=r.read();
  trace.push([[s.v,s.bref1,s.bref2,s.bref3,s.tref*1000],
    [s.rpm,s.grpm,s.beta1,s.beta2,s.beta3,s.te*1000,s.pa*1e6,s.ps*1e6,s.pc*1e6,
     s.p*1e6,s.tl*1e6,s.cp,s.tsr,s.slip]]);
}
console.log(JSON.stringify(trace));
"""
    trace = json.loads(subprocess.check_output(["node", "-e", javascript], cwd=ROOT, text=True))
    ins = ("wind_ms", "beta1_cmd_deg", "beta2_cmd_deg", "beta3_cmd_deg", "torque_cmd_nm")
    errors = dict.fromkeys(KEYS, 0.)
    with tempfile.TemporaryDirectory() as folder:
        fm = CoSimulation(path, descriptor, folder)
        try:
            fm.initialize(30., {}, dict(zip(ins, trace[0][0])))
            for i, (commands, want) in enumerate(trace):
                fm.set_values(dict(zip(ins, commands)), fm.inputs)
                got = fm.do_step(i*.01, .01)
                for k, expected in zip(KEYS, want, strict=True):
                    errors[k] = max(errors[k], abs(expected - got[k]))
        finally:
            fm.close()
    assert max(errors.values()) < .00001, errors
    return errors


def verify(use_fmpy):
    if use_fmpy:
        from fmpy import simulate_fmu
        from fmpy.validation import validate_fmu
    models = []
    for package in sorted(PACKAGE_DIR.glob("*.fmu")):
        desc = describe(package)
        assert desc["fmi_version"] == "2.0" and desc["co_simulation"] and desc["identifier"] == package.stem
        with zipfile.ZipFile(package) as z:
            verify_binary(z, desc["identifier"])
        if use_fmpy:
            issues = validate_fmu(str(package))
            assert not issues, issues
            results = simulate_fmu(str(package), stop_time=.05, output_interval=.01)
            assert len(results) == 6 and results[-1]["time"] == .05
        models.append({"model": package.stem, "win64": "PE x86-64", "linux64": "ELF x86-64",
                       **({"fmpy_schema": "passed", "fmpy_execution": sys.platform} if use_fmpy else {})})
    assert len(models) == 5
    turbine_package = PACKAGE_DIR / "CCWE87DF.fmu"
    return {"models": models, "parity_steps": 3000,
            "max_abs_native_vs_js": loopback_consistency(turbine_package, describe(turbine_package))}


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--fmpy", action="store_true", help="Also validate schema and simulate with independent FMPy")
    a = cli.parse_args()
    print(json.dumps(verify(a.fmpy), indent=2))
