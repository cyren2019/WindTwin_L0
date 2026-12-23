'use strict';
/*
 * WindTwin Modbus TCP register contract v1.
 *
 * Addresses are zero-based PDU offsets. Each register is one 16-bit word.
 * UINT32/INT32 values use high word first.
 */

const DEFAULT_PROFILE = Object.freeze({
  name: 'WindTwin Modbus v1 bench defaults',
  protocolVersion: 0x0100,
  unitId: 1,
  staleMs: 1000,
  controlWords: 16,
  feedbackWords: 24,
  pitchMinDeg: -5,
  pitchMaxDeg: 90,
  torqueMinNm: 0,
  torqueMaxNm: 8988,
  commandBits: Object.freeze({
    valid: 0x0001,
    enable: 0x0002,
    knownMask: 0x0003,
  }),
  acceptedPlcStates: Object.freeze([0x0003]),
  acceptedControlModes: Object.freeze([0x0001]),
  feedbackBits: Object.freeze({
    coherent: 0x0001,
    sessionActive: 0x0002,
    fresh: 0x0004,
    enabled: 0x0008,
    commandUsed: 0x0010,
    modelRunning: 0x0020,
    modelGenerating: 0x0040,
    fault: 0x0080,
  }),
  plcStates: Object.freeze({
    INIT: 0,
    READY: 1,
    GRID_CONNECTED_CLOSED_LOOP: 3,
    FAULT: 4,
  }),
  controlModes: Object.freeze({
    CLOSED_LOOP: 1,
  }),
  faults: Object.freeze({
    NONE: 0,
    NO_SESSION: 1,
    INVALID_COMMAND: 2,
    STATE_OR_MODE: 3,
    DUPLICATE_SEQUENCE: 4,
    SEQUENCE_ORDER: 5,
    COMMAND_TIMEOUT: 6,
    MODEL_ERROR: 7,
    CONFIGURATION_ERROR: 8,
    WIND_MODE_CONFLICT: 9,
    SEED_RESTORE_FAILED: 10,
  }),
  simStates: Object.freeze({
    INIT: 0,
    READY: 1,
    RUNNING: 2,
    FAULT: 3,
  }),
});

const FUNCTION_CODES = Object.freeze({
  READ_INPUT_REGISTERS: 0x04,
  WRITE_MULTIPLE_REGISTERS: 0x10,
});

const EXCEPTIONS = Object.freeze({
  ILLEGAL_FUNCTION: 0x01,
  ILLEGAL_DATA_ADDRESS: 0x02,
  ILLEGAL_DATA_VALUE: 0x03,
  SERVER_DEVICE_FAILURE: 0x04,
  GATEWAY_TARGET_FAILED: 0x0b,
});

const U16_MAX = 0xffff;
const U32_MAX = 0xffffffff;
const I16_MIN = -0x8000;
const I16_MAX = 0x7fff;
const I32_MIN = -0x80000000;
const I32_MAX = 0x7fffffff;

class ModbusContractError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ModbusContractError';
  }
}

function assert(condition, message) {
  if (!condition) throw new ModbusContractError(message);
}

function isRecord(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function resolveProfile(overrides) {
  if (overrides === undefined || overrides === null) return DEFAULT_PROFILE;
  assert(isRecord(overrides), 'Modbus 配置必须是 JSON 对象');
  const allowed = new Set(Object.keys(DEFAULT_PROFILE));
  for (const key of Object.keys(overrides)) assert(allowed.has(key), 'Modbus 配置包含未知字段 ' + key);
  const objectKeys = ['commandBits', 'feedbackBits', 'plcStates', 'controlModes', 'faults', 'simStates'];
  const profile = structuredClone(DEFAULT_PROFILE);
  for (const [key, value] of Object.entries(overrides)) {
    if (objectKeys.includes(key)) {
      assert(isRecord(value), 'Modbus 配置 ' + key + ' 必须是对象');
      profile[key] = {...profile[key], ...value};
    } else {
      profile[key] = Array.isArray(value) ? [...value] : value;
    }
  }
  return validateProfile(profile);
}

function validateProfile(profile) {
  const uint16 = value => Number.isInteger(value) && value >= 0 && value <= U16_MAX;
  assert(typeof profile.name === 'string' && profile.name.length > 0 && profile.name.length <= 100, 'Modbus 配置名称无效');
  assert(uint16(profile.protocolVersion), 'protocolVersion 必须是 UINT16');
  assert(uint16(profile.unitId) && profile.unitId <= 255, 'unitId 必须是 0～255');
  assert(Number.isFinite(profile.staleMs) && profile.staleMs >= 50 && profile.staleMs <= 60000,
    'staleMs 必须在 50～60000 ms 之间');
  assert(profile.controlWords === 16 && profile.feedbackWords === 24, '寄存器块固定为控制 16 字、反馈 24 字');
  assert(Number.isFinite(profile.pitchMinDeg) && Number.isFinite(profile.pitchMaxDeg) &&
    profile.pitchMinDeg < profile.pitchMaxDeg, '桨距范围无效');
  assert(Number.isFinite(profile.torqueMinNm) && Number.isFinite(profile.torqueMaxNm) &&
    profile.torqueMinNm < profile.torqueMaxNm, '转矩范围无效');
  for (const group of ['commandBits', 'feedbackBits', 'plcStates', 'controlModes', 'faults', 'simStates']) {
    assert(isRecord(profile[group]) && Object.keys(profile[group]).length > 0, 'Modbus 配置 ' + group + ' 无效');
    for (const value of Object.values(profile[group])) assert(uint16(value), 'Modbus 配置 ' + group + ' 含无效 UINT16');
  }
  assert(profile.commandBits.enable !== 0 && profile.commandBits.valid !== 0 &&
    profile.commandBits.enable !== profile.commandBits.valid &&
    profile.commandBits.knownMask === (profile.commandBits.valid | profile.commandBits.enable),
    'commandBits.knownMask 必须恰好包含 valid 和 enable');
  const feedbackValues = Object.values(profile.feedbackBits);
  assert(feedbackValues.every(bit => bit > 0 && (bit & (bit - 1)) === 0) &&
    new Set(feedbackValues).size === feedbackValues.length &&
    feedbackValues.reduce((a, b) => a | b, 0) === 0x00ff, 'feedbackBits 必须使用 8 个互不重叠的低位');
  assert(Array.isArray(profile.acceptedPlcStates) && profile.acceptedPlcStates.length > 0 &&
    profile.acceptedPlcStates.every(uint16), 'acceptedPlcStates 无效');
  assert(Array.isArray(profile.acceptedControlModes) && profile.acceptedControlModes.length > 0 &&
    profile.acceptedControlModes.every(uint16), 'acceptedControlModes 无效');
  assert(new Set(Object.values(profile.faults)).size === Object.values(profile.faults).length,
    '故障枚举值不能重复');
  assert(profile.faults.NONE === 0, '故障 NONE 必须为 0');
  return profile;
}

function u16(value) {
  return value & U16_MAX;
}

function putU16(registers, offset, value) {
  registers[offset] = u16(value);
}

function getU16(registers, offset) {
  return registers[offset] & U16_MAX;
}

function putU32(registers, offset, value) {
  const n = Number(value) >>> 0;
  registers[offset] = (n >>> 16) & U16_MAX;
  registers[offset + 1] = n & U16_MAX;
}

function getU32(registers, offset) {
  return (((registers[offset] & U16_MAX) << 16) | (registers[offset + 1] & U16_MAX)) >>> 0;
}

function putI16(registers, offset, value) {
  assert(Number.isFinite(value) && value >= I16_MIN && value <= I16_MAX, 'INT16 值超出范围');
  putU16(registers, offset, value);
}

function getI16(registers, offset) {
  const value = getU16(registers, offset);
  return value & 0x8000 ? value - 0x10000 : value;
}

function putI32(registers, offset, value) {
  assert(Number.isFinite(value) && value >= I32_MIN && value <= I32_MAX, 'INT32 值超出范围');
  putU32(registers, offset, Math.trunc(value));
}

function getI32(registers, offset) {
  return getU32(registers, offset) | 0;
}

function quantize(value, scale, min, max, field) {
  assert(Number.isFinite(value), field + ' 必须是有限数值');
  const rounded = Math.round(value / scale);
  assert(rounded >= min && rounded <= max, field + ' 超出可编码范围');
  return rounded;
}

function encodeControl(frame, rawProfile = DEFAULT_PROFILE) {
  const profile = validateProfile(rawProfile);
  assert(isRecord(frame), '控制帧必须是对象');
  const regs = new Array(profile.controlWords).fill(0);
  const quality = Number(frame.quality);
  assert(Number.isInteger(quality) && quality >= 0 && quality <= U16_MAX, 'quality 必须是 UINT16');
  putU16(regs, 0, frame.protocolVersion ?? profile.protocolVersion);
  putU32(regs, 1, frame.sessionId);
  putU32(regs, 3, frame.sequence);
  putU16(regs, 5, frame.plcState);
  putU16(regs, 6, frame.controlMode);
  putU16(regs, 7, quality);
  assert(Array.isArray(frame.pitchDeg) && frame.pitchDeg.length === 3, 'pitchDeg 需要三个叶片给定');
  frame.pitchDeg.forEach((value, index) => {
    putI16(regs, 8 + index, quantize(value, 0.01, I16_MIN, I16_MAX, 'pitchDeg[' + index + ']'));
  });
  putI32(regs, 11, quantize(frame.torqueNm, 0.1, I32_MIN, I32_MAX, 'torqueNm'));
  putU32(regs, 13, frame.plcTimestampMs ?? 0);
  regs[15] = 0;
  return regs;
}

function decodeControl(registers, rawProfile = DEFAULT_PROFILE) {
  const profile = validateProfile(rawProfile);
  assert(Array.isArray(registers) && registers.length === profile.controlWords,
    '控制写入必须正好包含 16 个保持寄存器');
  assert(registers.every(value => Number.isInteger(value) && value >= 0 && value <= U16_MAX),
    '保持寄存器值必须是 UINT16');
  const protocolVersion = getU16(registers, 0);
  const quality = getU16(registers, 7);
  const pitchDeg = [0, 1, 2].map(index => getI16(registers, 8 + index) / 100);
  const torqueNm = getI32(registers, 11) / 10;
  const reserved = getU16(registers, 15);
  assert(protocolVersion === profile.protocolVersion,
    '协议版本应为 0x' + profile.protocolVersion.toString(16).toUpperCase());
  assert(reserved === 0, '偏移 15 的预留寄存器必须为 0');
  assert((quality & ~profile.commandBits.knownMask) === 0, 'quality 含未定义位');
  assert((quality & profile.commandBits.valid) !== 0, 'quality.valid 未置位');
  assert(pitchDeg.every(value => value >= profile.pitchMinDeg && value <= profile.pitchMaxDeg),
    '桨距给定需在 ' + profile.pitchMinDeg + '～' + profile.pitchMaxDeg + '°');
  assert(torqueNm >= profile.torqueMinNm && torqueNm <= profile.torqueMaxNm,
    '转矩给定需在 ' + profile.torqueMinNm + '～' + profile.torqueMaxNm + ' N·m');
  return {
    protocolVersion,
    sessionId: getU32(registers, 1),
    sequence: getU32(registers, 3),
    plcState: getU16(registers, 5),
    controlMode: getU16(registers, 6),
    quality,
    enabled: (quality & profile.commandBits.enable) !== 0,
    pitchDeg,
    torqueNm,
    plcTimestampMs: getU32(registers, 13),
    reserved,
  };
}

function encodeFeedback(feedback, rawProfile = DEFAULT_PROFILE) {
  const profile = validateProfile(rawProfile);
  assert(isRecord(feedback) && isRecord(feedback.state), '反馈需要完整模型状态');
  const s = feedback.state;
  const regs = new Array(profile.feedbackWords).fill(0);
  putU16(regs, 0, profile.protocolVersion);
  putU32(regs, 1, feedback.sessionId ?? 0);
  putU32(regs, 3, feedback.feedbackSequence ?? 0);
  putU32(regs, 5, feedback.usedSequence ?? 0);
  putU16(regs, 7, feedback.flags ?? 0);
  putU16(regs, 8, feedback.fault ?? profile.faults.NONE);
  for (const [index, key] of ['beta1', 'beta2', 'beta3'].entries()) {
    const count = quantize(s[key], 0.01, I16_MIN, I16_MAX, key);
    putI16(regs, 9 + index, count);
  }
  const rotorCount = quantize(s.rpm, 0.01, 0, U16_MAX, 'rpm');
  putU16(regs, 12, rotorCount);
  const generatorCount = quantize(s.grpm, 0.1, 0, U32_MAX, 'grpm');
  putU32(regs, 13, generatorCount);
  const torqueCount = quantize(s.te * 1000, 0.1, I32_MIN, I32_MAX, 'torque');
  putI32(regs, 15, torqueCount);
  const activePowerCount = quantize(s.p * 1e6, 1, I32_MIN, I32_MAX, 'power');
  putI32(regs, 17, activePowerCount);
  const windCount = quantize(s.v, 0.01, 0, U16_MAX, 'wind');
  putU16(regs, 19, windCount);
  const timeCount = quantize(s.t * 1000, 1, 0, U32_MAX, 'time');
  putU32(regs, 20, timeCount);
  putU16(regs, 22, feedback.simState ?? profile.simStates.INIT);
  regs[23] = 0;
  return regs;
}

function decodeFeedback(registers, rawProfile = DEFAULT_PROFILE) {
  const profile = validateProfile(rawProfile);
  assert(Array.isArray(registers) && registers.length === profile.feedbackWords,
    '反馈读取必须正好包含 24 个输入寄存器');
  assert(registers.every(value => Number.isInteger(value) && value >= 0 && value <= U16_MAX),
    '输入寄存器值必须是 UINT16');
  return {
    protocolVersion: getU16(registers, 0),
    sessionId: getU32(registers, 1),
    feedbackSequence: getU32(registers, 3),
    usedSequence: getU32(registers, 5),
    flags: getU16(registers, 7),
    fault: getU16(registers, 8),
    pitchDeg: [getI16(registers, 9) / 100, getI16(registers, 10) / 100, getI16(registers, 11) / 100],
    rotorRpm: getU16(registers, 12) / 100,
    generatorRpm: getU32(registers, 13) / 10,
    torqueNm: getI32(registers, 15) / 10,
    activePowerW: getI32(registers, 17),
    windMs: getU16(registers, 19) / 100,
    simTimeMs: getU32(registers, 20),
    simState: getU16(registers, 22),
    reserved: getU16(registers, 23),
  };
}

module.exports = {
  DEFAULT_PROFILE,
  FUNCTION_CODES,
  EXCEPTIONS,
  ModbusContractError,
  resolveProfile,
  validateProfile,
  encodeControl,
  decodeControl,
  encodeFeedback,
  decodeFeedback,
};
