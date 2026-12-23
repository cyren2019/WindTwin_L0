'use strict';

/*
 * Standalone WindTwin Modbus TCP bench server.
 *
 * The process owns one CCWE87DF model. Wind is supplied by the configured
 * platform profile, while pitch and torque commands are owned by the PLC.
 */

const fs = require('node:fs');
const {parseArgs} = require('node:util');
const WT = require('./src/engine.cjs');
const LabClock = require('./src/session.cjs');
const Contract = require('./src/modbus-contract.cjs');
const ModbusBridge = require('./src/modbus-bridge.cjs');
const {ModbusTcpServer} = require('./src/modbus-tcp-server.cjs');

function parsePositiveNumber(name, text, min, max, integer = false) {
  const value = Number(text);
  if (!Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
    throw Error(name + ' 需在 ' + min + '～' + max + (integer ? ' 之间且为整数' : ' 之间'));
  }
  return value;
}

function loadProfile(values) {
  let profile = {};
  if (values.profile) {
    const text = fs.readFileSync(values.profile, 'utf8');
    if (Buffer.byteLength(text) > 65536) throw Error('Modbus 配置文件需小于 64 KiB');
    profile = JSON.parse(text);
  }
  if (values['stale-ms'] !== undefined) profile.staleMs = Number(values['stale-ms']);
  if (values['unit-id'] !== undefined) profile.unitId = Number(values['unit-id']);
  return Contract.resolveProfile(profile);
}

function createWarmState(config, warmupSeconds, anchorWind) {
  if (warmupSeconds === 0) return null;
  const warmConfig = structuredClone(config);
  warmConfig.wind = {...warmConfig.wind, mode:'steady', lo:anchorWind, hi:anchorWind};
  const warm = new WT.Run(warmConfig);
  const count = Math.round(warmupSeconds / WT.dt);
  for (let i = 0; i < count; i++) warm.step();
  return warm.exportState(true);
}

async function main() {
  const {values} = parseArgs({options:{
    host:{type:'string'},
    port:{type:'string'},
    'unit-id':{type:'string'},
    'stale-ms':{type:'string'},
    profile:{type:'string'},
    'wind-profile':{type:'string', default:'steady'},
    'wind-lo':{type:'string', default:'12'},
    'wind-hi':{type:'string', default:'12'},
    'warmup-s':{type:'string', default:'180'},
    help:{type:'boolean'},
  }});
  if (values.help) {
    console.log('node modbus-server.cjs [--host 127.0.0.1] [--port 1502] [--unit-id 1] ' +
      '[--profile profile.json] [--stale-ms 1000] [--wind-profile steady|step|ramp|gust|noise] ' +
      '[--wind-lo 12] [--wind-hi 12] [--warmup-s 180]');
    return;
  }
  const host = values.host ?? process.env.WT_MODBUS_HOST ?? '127.0.0.1';
  const port = parsePositiveNumber('port', values.port ?? process.env.WT_MODBUS_PORT ?? '1502', 0, 65535, true);
  const profile = loadProfile(values);
  const windProfile = values['wind-profile'];
  if (!['steady', 'step', 'ramp', 'gust', 'noise'].includes(windProfile)) {
    throw Error('wind-profile 仅支持 steady、step、ramp、gust、noise');
  }
  const windLo = parsePositiveNumber('wind-lo', values['wind-lo'], 2, 45);
  let windHi = parsePositiveNumber('wind-hi', values['wind-hi'], 2, 45);
  const warmupSeconds = parsePositiveNumber('warmup-s', values['warmup-s'], 0, 600);
  if (windProfile === 'steady') windHi = windLo;

  const config = WT.defaults('CCWE87DF');
  config.wind = {...config.wind, mode:windProfile, lo:windLo, hi:windHi};
  WT.validate(config);
  const anchorWind = windProfile === 'noise' ? (windLo + windHi) / 2 : windLo;
  let seedState = null;
  try {
    seedState = createWarmState(config, warmupSeconds, anchorWind);
  } catch (error) {
    throw Error('预稳定失败，请降低 wind-lo 或使用 --warmup-s 0：' + error.message);
  }

  const clock = new LabClock(performance.now(), 'CCWE87DF');
  const startedAt = performance.now();
  clock.apply({op:'load', config}, startedAt);
  if (seedState) clock.r.restoreState(structuredClone(seedState));
  clock.live = false;
  clock.epoch = startedAt - clock.r.k * WT.dt * 1000;
  const bridge = new ModbusBridge({clock, profile, seedState});
  const server = new ModbusTcpServer({bridge, host, port, unitId:profile.unitId});
  const address = await server.start();
  const timer = setInterval(() => {
    const before = clock.r.k;
    const now = performance.now();
    bridge.beforeTick(now);
    clock.tick(now);
    bridge.afterTick(before, performance.now());
  }, 3);
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    clearInterval(timer);
    await server.stop();
    process.exit(0);
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  console.log(JSON.stringify({
    event:'modbus-ready',
    model:'CCWE87DF',
    host:address.host,
    port:address.port,
    unitId:profile.unitId,
    profile:profile.name,
    staleMs:profile.staleMs,
    wind:{mode:windProfile, lo:windLo, hi:windHi},
    warmupSeconds,
    seeded:!!seedState,
  }));
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
