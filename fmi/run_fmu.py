"""Inspect or run an FMI 2.0 Co-Simulation FMU with scalar Real inputs/outputs."""

import argparse
import csv
import ctypes as C
import json
import math
import platform
import re
import stat
import sys
import tempfile
import time
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path, PurePosixPath


def describe(package):
    with zipfile.ZipFile(package) as archive:
        entry = archive.getinfo("modelDescription.xml")
        if entry.file_size > 2 * 1024 * 1024:
            raise ValueError("modelDescription.xml exceeds 2 MiB")
        xml = archive.read(entry)
        if b"<!DOCTYPE" in xml.upper().replace(b"\x00", b""):
            raise ValueError("DTD is not accepted")
        root = ET.fromstring(xml)
        cs = root.find("CoSimulation")
        info = {
            "model": root.get("modelName"),
            "fmi_version": root.get("fmiVersion"),
            "co_simulation": cs is not None,
            "guid": root.get("guid"),
            "identifier": cs.get("modelIdentifier") if cs is not None else None,
            "variables": {},
            "binaries": [i.filename for i in archive.infolist() if i.filename.startswith("binaries/")
                         and i.filename.lower().endswith((".dll", ".so", ".dylib"))],
        }
        for node in root.findall("./ModelVariables/ScalarVariable"):
            child = node.find("Real")
            if child is None:
                continue
            info["variables"][node.attrib["name"]] = {
                "ref": int(node.attrib["valueReference"]),
                "unit": child.get("unit"),
                "causality": node.get("causality", "local"),
                "start": child.get("start"),
            }
    return info


def platform_library(info):
    if info["fmi_version"] != "2.0" or not info["co_simulation"]:
        raise ValueError("Native execution requires FMI 2.0 Co-Simulation")
    identifier = info["identifier"] or ""
    if not re.fullmatch(r"[a-zA-Z_][a-zA-Z_0-9]*", identifier) or not info["guid"]:
        raise ValueError("Invalid FMI modelIdentifier or guid")
    if C.sizeof(C.c_void_p) != 8 or platform.machine().lower() not in ("x86_64", "amd64"):
        raise ValueError("This runner supports x86-64 hosts")
    if sys.platform == "win32":
        return "binaries/win64/", identifier + ".dll"
    if sys.platform.startswith("linux"):
        return "binaries/linux64/", identifier + ".so"
    raise ValueError("This runner supports Windows and Linux")


def extract_runtime(package, destination, binary_dir):
    """Extract native libraries/resources only, with bounded size and safe paths."""
    seen = set()
    total = 0
    with zipfile.ZipFile(package) as archive:
        for entry in archive.infolist():
            path = PurePosixPath(entry.filename)
            if entry.is_dir() or not entry.filename.startswith((binary_dir, "resources/")):
                continue
            key = str(path).casefold() if sys.platform == "win32" else str(path)
            if (
                path.is_absolute() or ".." in path.parts or "\\" in entry.filename or ":" in entry.filename
                or stat.S_ISLNK(entry.external_attr >> 16) or key in seen
            ):
                raise ValueError(f"Unsafe or duplicate archive entry {entry.filename}")
            total += entry.file_size
            if total > 512 * 1024 * 1024:
                raise ValueError("Runtime files exceed 512 MiB extracted")
            seen.add(key)
            target = destination.joinpath(*path.parts)
            target.parent.mkdir(parents=True, exist_ok=True)
            with archive.open(entry) as source, target.open("wb") as file:
                while data := source.read(1024 * 1024):
                    file.write(data)


LOG = C.CFUNCTYPE(None, C.c_void_p, C.c_char_p, C.c_int, C.c_char_p, C.c_char_p)
ALLOC = C.CFUNCTYPE(C.c_void_p, C.c_size_t, C.c_size_t)
FREE = C.CFUNCTYPE(None, C.c_void_p)
FINISHED = C.CFUNCTYPE(None, C.c_void_p, C.c_int)


class Callbacks(C.Structure):
    _fields_ = [
        ("logger", LOG), ("allocateMemory", ALLOC), ("freeMemory", FREE),
        ("stepFinished", FINISHED), ("componentEnvironment", C.c_void_p),
    ]


class CoSimulation:
    def __init__(self, path, info, folder):
        prefix, name = platform_library(info)
        if prefix + name not in info["binaries"]:
            raise ValueError(f"FMU lacks {prefix}{name}")
        directory = Path(folder).resolve()
        extract_runtime(path, directory, prefix)
        resources = directory / "resources"
        resources.mkdir(exist_ok=True)
        libpath = directory / prefix / name
        self.library = C.CDLL(str(libpath))
        self.inputs = {k: v["ref"] for k, v in info["variables"].items() if v["causality"] == "input"}
        self.outputs = {k: v["ref"] for k, v in info["variables"].items() if v["causality"] == "output"}
        self.parameters = {k: v["ref"] for k, v in info["variables"].items() if v["causality"] == "parameter"}
        self.allocations = {}
        self.component = None
        self.callbacks = Callbacks(LOG(lambda *_: None), ALLOC(self.allocate), FREE(self.release),
                                   FINISHED(lambda *_: None), None)
        self.setup = self.fn("SetupExperiment", C.c_int, C.c_void_p, C.c_int, C.c_double,
                             C.c_double, C.c_int, C.c_double)
        self.enter = self.fn("EnterInitializationMode", C.c_int, C.c_void_p)
        self.exit = self.fn("ExitInitializationMode", C.c_int, C.c_void_p)
        self.set = self.fn("SetReal", C.c_int, C.c_void_p, C.POINTER(C.c_uint), C.c_size_t, C.POINTER(C.c_double))
        self.get = self.fn("GetReal", C.c_int, C.c_void_p, C.POINTER(C.c_uint), C.c_size_t, C.POINTER(C.c_double))
        self.step = self.fn("DoStep", C.c_int, C.c_void_p, C.c_double, C.c_double, C.c_int)
        self.terminate = self.fn("Terminate", C.c_int, C.c_void_p)
        self.free = self.fn("FreeInstance", None, C.c_void_p)
        instantiate = self.fn("Instantiate", C.c_void_p, C.c_char_p, C.c_int, C.c_char_p, C.c_char_p,
                              C.POINTER(Callbacks), C.c_int, C.c_int)
        self.component = instantiate(b"windtwin", 1, info["guid"].encode(), (resources.as_uri()+"/").encode(),
                                     C.byref(self.callbacks), 0, 0)
        if not self.component:
            raise RuntimeError("fmi2Instantiate failed")
        self.running = False

    def allocate(self, count, size):
        if count * size > 512 * 1024 * 1024:
            return None
        try:
            buf = C.create_string_buffer(max(1, count * size))
        except MemoryError:
            return None
        address = C.addressof(buf)
        self.allocations[address] = buf
        return address

    def release(self, address):
        self.allocations.pop(address, None)

    def fn(self, name, result, *args):
        f = getattr(self.library, "fmi2" + name)
        f.restype, f.argtypes = result, args
        return f

    def check(self, status, operation):
        if status > 1:
            raise RuntimeError(f"{operation} returned FMI status {status}")

    def set_values(self, values, names):
        if values:
            n = len(values)
            refs = (C.c_uint * n)(*(names[k] for k in values))
            numbers = (C.c_double * n)(*values.values())
            self.check(self.set(self.component, refs, n, numbers), "fmi2SetReal")

    def read(self):
        n = len(self.outputs)
        if not n:
            return {}
        refs = (C.c_uint * n)(*self.outputs.values())
        vals = (C.c_double * n)()
        self.check(self.get(self.component, refs, n, vals), "fmi2GetReal")
        return dict(zip(self.outputs, vals))

    def initialize(self, duration, parameters, inputs):
        self.check(self.setup(self.component, 0, 0., 0., 1, duration), "fmi2SetupExperiment")
        self.set_values(parameters, self.parameters)
        self.set_values(inputs, self.inputs)
        self.check(self.enter(self.component), "fmi2EnterInitializationMode")
        self.check(self.exit(self.component), "fmi2ExitInitializationMode")
        self.running = True

    def do_step(self, when, step):
        self.check(self.step(self.component, when, step, 1), f"fmi2DoStep at {when:.6g} s")
        return self.read()

    def close(self):
        if self.component:
            if self.running:
                self.terminate(self.component)
            self.free(self.component)
            self.component = None
        if self.library and sys.platform == "win32":
            import _ctypes
            _ctypes.FreeLibrary(self.library._handle)
            self.library = None


def parse_assignments(items):
    result = {}
    for pair in items:
        key, value = pair.split("=", 1)
        val = float(value)
        if not math.isfinite(val):
            raise ValueError(f"Nonfinite assignment {key}")
        result[key] = val
    return result


def load_csv(path):
    with path.open(newline="", encoding="utf-8-sig") as file:
        r = csv.DictReader(file)
        if not r.fieldnames or r.fieldnames[0] != "time_s" or len(set(r.fieldnames)) != len(r.fieldnames):
            raise ValueError("CSV needs unique columns starting with time_s")
        time_input = []
        for row in r:
            if None in row or not all(row.values()):
                raise ValueError("CSV row length mismatch")
            when = float(row.pop("time_s"))
            vals = {k: float(v) for k, v in row.items()}
            if not math.isfinite(when) or not all(map(math.isfinite, vals.values())) or (
                when <= time_input[-1][0] if time_input else when != 0
            ):
                raise ValueError("CSV times must start at zero and increase")
            time_input.append((when, vals))
    if not time_input:
        raise ValueError("Empty input CSV")
    return time_input


def run(a, info):
    records = load_csv(a.input) if a.input else [(0, {})]
    duration = a.seconds if a.seconds is not None else (records[-1][0] or 10.)
    if not math.isfinite(duration) or not math.isfinite(a.step) or not 0 < a.step <= 1 or duration < a.step:
        raise ValueError("Invalid duration or communication step")
    args = parse_assignments(a.set)
    if set(args) - info["variables"].keys():
        raise ValueError("Unknown --set variable")
    params = {k: v for k, v in args.items() if info["variables"][k]["causality"] == "parameter"}
    constants = {k: v for k, v in args.items() if info["variables"][k]["causality"] == "input"}
    if len(args) != len(params) + len(constants):
        raise ValueError("--set applies only to inputs and parameters")
    # On Windows the OS may keep the loaded DLL mapped until this process exits.
    with tempfile.TemporaryDirectory(prefix="windtwin-fmu-", ignore_cleanup_errors=True) as scratch:
        model = CoSimulation(a.fmu, info, scratch)
        try:
            if set(records[0][1]) - model.inputs.keys():
                raise ValueError("CSV columns must match FMI input names")
            model.initialize(duration, params, {**constants, **records[0][1]})
            fieldnames = ["time_s", *model.outputs]
            handle = a.output.open("w", newline="", encoding="utf-8") if a.output else None
            try:
                writer = csv.DictWriter(handle, fieldnames=fieldnames) if handle else None
                if writer:
                    writer.writeheader()
                    writer.writerow({"time_s": 0, **model.read()})
                current = 0.
                idx = 0
                n = math.ceil(duration / a.step - 1e-10)
                started = time.monotonic()
                for step in range(n):
                    current = step*a.step
                    next_time = min(duration, (step+1)*a.step)
                    if a.paced:
                        time.sleep(max(0., started+next_time-time.monotonic()))
                    while idx+1 < len(records) and records[idx+1][0] <= current+1e-12:
                        idx += 1
                    model.set_values({**constants, **records[idx][1]}, model.inputs)
                    last = model.do_step(current, next_time-current)
                    if writer:
                        writer.writerow({"time_s": next_time, **last})
                return {"model": info["model"], "steps": n, "sim_s": duration,
                        "wall_s": time.monotonic()-started, "paced": a.paced, "final": last}
            finally:
                if handle:
                    handle.close()
        finally:
            model.close()


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("fmu", type=Path)
    cli.add_argument("--inspect", action="store_true", help="Read only XML metadata, without loading native code")
    cli.add_argument("--trusted", action="store_true", help="Load and execute this trusted FMU's native code")
    cli.add_argument("--input", type=Path, help="CSV columns time_s and FMI Real input names, zero order held")
    cli.add_argument("--output", type=Path)
    cli.add_argument("--set", action="append", default=[], metavar="NAME=VALUE")
    cli.add_argument("--step", type=float, default=.01)
    cli.add_argument("--seconds", type=float)
    cli.add_argument("--paced", action="store_true")
    a = cli.parse_args()
    try:
        if not a.inspect and not a.trusted:
            cli.error("Use --inspect to view metadata or --trusted to execute a known FMU")
        descriptor = describe(a.fmu)
        print(json.dumps(descriptor if a.inspect else run(a, descriptor), indent=2, ensure_ascii=False))
    except (OSError, ValueError, RuntimeError, KeyError, zipfile.BadZipFile, ET.ParseError) as err:
        print(str(err), file=sys.stderr)
        sys.exit(1)
