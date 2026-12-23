'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const {spawn} = require('node:child_process');
const {setTimeout:delay} = require('node:timers/promises');
const Contract = require('../src/modbus-contract.cjs');
const {ModbusTcpClient, ModbusException} = require('../src/modbus-client.cjs');

const root = path.resolve(__dirname, '..');
const profile = Contract.DEFAULT_PROFILE;
const F = profile.feedbackBits;
const fault = profile.faults;

function startServer(extra = []) {
  const child = spawn(process.execPath, ['modbus-server.cjs', ...extra], {
    cwd:root, stdio:['ignore', 'pipe', 'pipe'], windowsHide:true,
  });
  let stdout = '', stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', text => stderr += text);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill();
      reject(Error('Modbus Server 启动超时：' + stderr));
    }, 8000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', text => {
      stdout += text;
      const newline = stdout.indexOf('\n');
      if (newline < 0 || !stdout.startsWith('{"event":"modbus-ready"')) return;
      clearTimeout(timer);
      const ready = JSON.parse(stdout.slice(0, newline));
      child.removeAllListeners('exit');
      resolve({
        child, ready, stderr:() => stderr,
        async stop() {
          if (child.exitCode !== null) return;
          child.kill('SIGTERM');
          await Promise.race([new Promise(ok => child.once('exit', ok)), delay(2000)]);
          if (child.exitCode === null) child.kill();
        },
      });
    });
    child.once('exit', code => {
      clearTimeout(timer);
      reject(Error('Modbus Server 提前退出 ' + code + '：' + stderr));
    });
    child.once('error', reject);
  });
}

async function waitFeedback(client, predicate, timeoutMs = 2000) {
  const until = performance.now() + timeoutMs;
  let last;
  while (performance.now() < until) {
    last = Contract.decodeFeedback(await client.readInputRegisters(0, 24));
    if (predicate(last)) return last;
    await delay(15);
  }
  throw Error('等待反馈条件超时：' + JSON.stringify(last));
}

function control(overrides = {}) {
  return {
    sessionId:0x12345678,
    sequence:0,
    plcState:profile.plcStates.GRID_CONNECTED_CLOSED_LOOP,
    controlMode:profile.controlModes.CLOSED_LOOP,
    quality:profile.commandBits.valid | profile.commandBits.enable,
    pitchDeg:[0, 0, 0],
    torqueNm:6000,
    plcTimestampMs:123,
    ...overrides,
  };
}

function contractTests() {
  const frame = control({
    sessionId:0x12345678, sequence:0x89abcdef, pitchDeg:[-5, -0.25, 90], torqueNm:8036.6,
  });
  const registers = Contract.encodeControl(frame);
  assert.deepEqual(registers.slice(0, 8), [0x0100, 0x1234, 0x5678, 0x89ab, 0xcdef, 3, 1, 3]);
  assert.deepEqual(registers.slice(8, 11), [(-500) & 0xffff, (-25) & 0xffff, 9000]);
  assert.deepEqual(registers.slice(11, 13), [80366 >>> 16, 80366 & 0xffff]);
  assert.equal(Contract.decodeControl(registers).torqueNm, 8036.6);
  assert.deepEqual(Contract.decodeControl(registers).pitchDeg, [-5, -0.25, 90]);
  assert.throws(() => Contract.decodeControl([...registers.slice(0, 15), 1]), /预留/);
  assert.throws(() => Contract.decodeControl(Contract.encodeControl(control({protocolVersion:0x0200}))), /协议版本/);
  assert.throws(() => Contract.decodeControl(Contract.encodeControl(control({quality:0}))), /quality.valid/);
  assert.throws(() => Contract.decodeControl(Contract.encodeControl(control({quality:7}))), /未定义位/);
  assert.throws(() => Contract.decodeControl(Contract.encodeControl(control({torqueNm:9000}))), /转矩给定/);
  assert.throws(() => Contract.encodeControl(control({pitchDeg:[0, 0, 1, 2]})), /三个叶片/);

  const feedback = Contract.encodeFeedback({
    sessionId:0x89abcdef,
    feedbackSequence:0x01020304,
    usedSequence:0xfedcba98,
    flags:0x007f,
    fault:0,
    simState:profile.simStates.RUNNING,
    state:{beta1:-0.25, beta2:0, beta3:12.34, rpm:17.69, grpm:1830, te:8.0366, p:-1.25, v:14, t:123.45},
  });
  assert.deepEqual(feedback.slice(0, 9), [0x0100, 0x89ab, 0xcdef, 0x0102, 0x0304, 0xfedc, 0xba98, 0x007f, 0]);
  assert.equal(feedback[12], 1769);
  assert.deepEqual(Contract.decodeFeedback(feedback).pitchDeg, [-0.25, 0, 12.34]);
  assert.equal(Contract.decodeFeedback(feedback).torqueNm, 8036.6);
  assert.equal(Contract.decodeFeedback(feedback).activePowerW, -1250000);
  assert.equal(Contract.decodeFeedback(feedback).generatorRpm, 1830);
  assert.equal(feedback[23], 0);
}

async function protocolTests() {
  contractTests();
  const host = await startServer(['--port', '0', '--wind-profile', 'step', '--wind-lo', '8',
    '--wind-hi', '14', '--warmup-s', '180', '--stale-ms', '1000']);
  const client = new ModbusTcpClient({port:host.ready.port, unitId:profile.unitId, timeoutMs:800});
  try {
    await client.connect();
    const initial = Contract.decodeFeedback(await client.readInputRegisters(0, 24));
    assert.equal(initial.protocolVersion, profile.protocolVersion);
    assert.equal(initial.sessionId, 0);
    assert.equal(initial.fault, fault.NO_SESSION);
    assert.equal(initial.flags, F.coherent | F.fault);
    assert.equal(initial.simState, profile.simStates.INIT);
    assert.equal(initial.simTimeMs, 0);
    assert.ok(Math.abs(initial.rotorRpm - 16.37) < 0.02);
    assert.ok(initial.activePowerW > 850000, '低风预稳定工作点应处于并网发电状态');

    const unsupported = await client.requestPdu(Buffer.from([0x03, 0, 0, 0, 24]));
    assert.deepEqual([...unsupported], [0x83, Contract.EXCEPTIONS.ILLEGAL_FUNCTION]);
    await assert.rejects(() => client.readInputRegisters(1, 24), error =>
      error instanceof ModbusException && error.code === Contract.EXCEPTIONS.ILLEGAL_DATA_ADDRESS);
    await assert.rejects(() => client.writeMultipleRegisters(1, new Array(16).fill(0)), error =>
      error instanceof ModbusException && error.code === Contract.EXCEPTIONS.ILLEGAL_DATA_ADDRESS);

    const wrongUnit = new ModbusTcpClient({port:host.ready.port, unitId:2, timeoutMs:800});
    await wrongUnit.connect();
    const wrongUnitReply = await wrongUnit.requestPdu(Buffer.from([0x04, 0, 0, 0, 24]));
    assert.deepEqual([...wrongUnitReply], [0x84, Contract.EXCEPTIONS.GATEWAY_TARGET_FAILED]);
    wrongUnit.close();

    const invalidRegisters = Contract.encodeControl(control({protocolVersion:0x0200}));
    await assert.rejects(() => client.writeMultipleRegisters(0, invalidRegisters), error =>
      error instanceof ModbusException && error.code === Contract.EXCEPTIONS.ILLEGAL_DATA_VALUE);
    let fb = Contract.decodeFeedback(await client.readInputRegisters(0, 24));
    assert.equal(fb.fault, fault.INVALID_COMMAND);
    assert.ok((fb.flags & F.fault) !== 0 && (fb.flags & F.sessionActive) === 0);

    const session1 = 0x12345678;
    await client.writeMultipleRegisters(0, Contract.encodeControl(control({sessionId:session1, sequence:100, torqueNm:6000})));
    fb = await waitFeedback(client, x => x.sessionId === session1 && x.usedSequence === 100 &&
      (x.flags & F.commandUsed) !== 0);
    const session1UsedSequence = fb.usedSequence;
    assert.equal(fb.fault, fault.NONE);
    assert.equal(fb.flags, F.coherent | F.sessionActive | F.fresh | F.enabled | F.commandUsed |
      F.modelRunning | F.modelGenerating);
    assert.equal(fb.simState, profile.simStates.RUNNING);
    assert.ok(fb.simTimeMs > 0);
    const faultBeforeTimeout = fb.fault;
    assert.equal(faultBeforeTimeout, 0);

    await delay(260);
    const moving = Contract.decodeFeedback(await client.readInputRegisters(0, 24));
    assert.ok(moving.torqueNm > fb.torqueNm + 50, '实际电磁转矩应响应给定');
    assert.ok(moving.simTimeMs > fb.simTimeMs);

    const duplicate = Contract.encodeControl(control({sessionId:session1, sequence:100, torqueNm:6000}));
    await client.writeMultipleRegisters(0, duplicate);
    const duplicateFeedback = Contract.decodeFeedback(await client.readInputRegisters(0, 24));
    assert.equal(duplicateFeedback.fault, fault.DUPLICATE_SEQUENCE);
    assert.equal(duplicateFeedback.usedSequence, 100);
    assert.ok((duplicateFeedback.flags & F.fault) !== 0 && (duplicateFeedback.flags & F.commandUsed) === 0);
    const frozenAt = duplicateFeedback.simTimeMs;
    await delay(90);
    const frozen = Contract.decodeFeedback(await client.readInputRegisters(0, 24));
    assert.equal(frozen.simTimeMs, frozenAt, '重复序号后应冻结模型');

    await client.writeMultipleRegisters(0, Contract.encodeControl(control({sessionId:session1, sequence:101})));
    const stillLocked = Contract.decodeFeedback(await client.readInputRegisters(0, 24));
    assert.equal(stillLocked.fault, fault.DUPLICATE_SEQUENCE);
    assert.equal(stillLocked.usedSequence, 100);

    const session2 = 0x22345678;
    await client.writeMultipleRegisters(0, Contract.encodeControl(control({
      sessionId:session2, sequence:500, pitchDeg:[1, 2, 3], torqueNm:6000,
    })));
    fb = await waitFeedback(client, x => x.sessionId === session2 && x.usedSequence === 500 &&
      (x.flags & F.commandUsed) !== 0);
    assert.equal(fb.fault, fault.NONE);
    assert.ok(fb.pitchDeg[2] > fb.pitchDeg[1] && fb.pitchDeg[1] > fb.pitchDeg[0] &&
      fb.pitchDeg[0] > 0, '新会话应恢复预稳定状态并逐叶片响应');
    assert.ok(fb.simTimeMs < 1000, '新会话模型时间应从预稳定时刻起算');

    await client.writeMultipleRegisters(0, Contract.encodeControl(control({sessionId:session2, sequence:502})));
    const gap = Contract.decodeFeedback(await client.readInputRegisters(0, 24));
    assert.equal(gap.fault, fault.SEQUENCE_ORDER);
    const gapTime = gap.simTimeMs;
    await delay(80);
    assert.equal(Contract.decodeFeedback(await client.readInputRegisters(0, 24)).simTimeMs, gapTime);

    const session3 = 0x32345678;
    await client.writeMultipleRegisters(0, Contract.encodeControl(control({sessionId:session3, sequence:0})));
    fb = await waitFeedback(client, x => x.sessionId === session3 && x.usedSequence === 0 &&
      (x.flags & F.commandUsed) !== 0);
    assert.equal(fb.fault, fault.NONE);
    await delay(1120);
    const timedOut = Contract.decodeFeedback(await client.readInputRegisters(0, 24));
    assert.equal(timedOut.fault, fault.COMMAND_TIMEOUT);
    assert.ok((timedOut.flags & F.fault) !== 0 && (timedOut.flags & F.modelRunning) === 0);
    const timeoutAt = timedOut.simTimeMs;
    await delay(80);
    assert.equal(Contract.decodeFeedback(await client.readInputRegisters(0, 24)).simTimeMs, timeoutAt);

    await client.writeMultipleRegisters(0, Contract.encodeControl(control({sessionId:session3, sequence:1})));
    fb = await waitFeedback(client, x => x.usedSequence === 1 && (x.flags & F.commandUsed) !== 0);
    assert.equal(fb.fault, fault.NONE);
    assert.ok(fb.simTimeMs > timeoutAt, '同一会话收到下一连续序号后应恢复步进');

    await client.writeMultipleRegisters(0, Contract.encodeControl(control({
      sessionId:session3, sequence:2, quality:profile.commandBits.valid,
    })));
    await delay(35);
    const disabled = Contract.decodeFeedback(await client.readInputRegisters(0, 24));
    assert.equal(disabled.fault, fault.NONE);
    assert.equal(disabled.usedSequence, 1);
    assert.ok((disabled.flags & F.fresh) !== 0 && (disabled.flags & F.enabled) === 0 &&
      (disabled.flags & F.commandUsed) === 0 && (disabled.flags & F.modelRunning) === 0);
    const disabledAt = disabled.simTimeMs;
    await delay(60);
    assert.equal(Contract.decodeFeedback(await client.readInputRegisters(0, 24)).simTimeMs, disabledAt);
    await client.writeMultipleRegisters(0, Contract.encodeControl(control({sessionId:session3, sequence:3})));
    fb = await waitFeedback(client, x => x.usedSequence === 3 && (x.flags & F.modelRunning) !== 0);
    assert.equal(fb.fault, fault.NONE);
    assert.ok(fb.simTimeMs > disabledAt);
    return {
      initialWorkPoint:{rotorRpm:initial.rotorRpm, torqueNm:initial.torqueNm, powerW:initial.activePowerW},
      session1UsedSequence,
      checks:['register encoding','signed values','FC exceptions','session reset','duplicate/gap',
        'timeout freeze and recovery','disabled freeze and recovery'],
    };
  } finally {
    client.close();
    await host.stop();
  }
}

async function closedLoopTest() {
  const host = await startServer(['--port', '0', '--wind-profile', 'step', '--wind-lo', '8',
    '--wind-hi', '14', '--warmup-s', '180', '--stale-ms', '1000']);
  try {
    const child = spawn(process.execPath, ['tools/modbus-bench-client.cjs', '--port', String(host.ready.port),
      '--seconds', '18', '--poll-ms', '50', '--session', '305419896',
      '--output', 'checks/modbus-bench-result.json', '--trace', 'checks/modbus-bench-trace.csv'], {
      cwd:root, stdio:['ignore', 'pipe', 'pipe'], windowsHide:true,
    });
    let stdout = '', stderr = '';
    child.stdout.on('data', data => stdout += data);
    child.stderr.on('data', data => stderr += data);
    const code = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', resolve);
    });
    const result = JSON.parse(fs.readFileSync(path.join(__dirname, 'modbus-bench-result.json'), 'utf8'));
    assert.equal(code, 0, stderr || stdout);
    assert.equal(result.passed, true);
    assert.deepEqual(result.commands, {writes:360, usedAcks:360, missingAck:0, lastSequence:359});
    assert.equal(result.controller.finalRpmError < 0.1, true);
    assert.equal(result.controller.pitchActualRangeDeg > 10, true);
    assert.equal(result.controller.torqueActualRangeNm > 2000, true);
    return result;
  } finally {
    await host.stop();
  }
}

async function freeTcpPort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const portNumber = probe.address().port;
      probe.close(error => error ? reject(error) : resolve(portNumber));
    });
  });
}

async function startIntegrated(extraEnv = {}) {
  const httpPort = await freeTcpPort();
  const env = {...process.env};
  for (const key of ['WT_MODBUS_HOST', 'WT_MODBUS_PORT', 'WT_MODBUS_UNIT_ID', 'WT_MODBUS_STALE_MS', 'WT_MODBUS_PROFILE']) delete env[key];
  env.WT_PORT = String(httpPort);
  Object.assign(env, extraEnv);
  const child = spawn(process.execPath, ['server.cjs'], {
    cwd:root,
    env,
    stdio:['ignore', 'pipe', 'pipe'], windowsHide:true,
  });
  let stdout = '', stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', text => stderr += text);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill();
      reject(Error('联合进程启动超时：' + stdout + stderr));
    }, 8000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', text => {
      stdout += text;
      const httpMatch = stdout.match(/WindTwin L0\s+http:\/\/127\.0\.0\.1:(\d+)/);
      if (!httpMatch) return;
      clearTimeout(timer);
      child.removeAllListeners('exit');
      resolve({
        child, httpPort:Number(httpMatch[1]),
        async stop() {
          if (child.exitCode !== null) return;
          child.kill('SIGTERM');
          await Promise.race([new Promise(ok => child.once('exit', ok)), delay(2000)]);
          if (child.exitCode === null) child.kill();
        },
      });
    });
    child.once('exit', code => {
      clearTimeout(timer);
      reject(Error('联合进程提前退出 ' + code + '：' + stderr));
    });
    child.once('error', reject);
  });
}

async function environmentInitialTest() {
  const modbusPort = await freeTcpPort();
  const processHost = await startIntegrated({
    WT_MODBUS_HOST:'127.0.0.1',
    WT_MODBUS_PORT:String(modbusPort),
    WT_MODBUS_UNIT_ID:'3',
    WT_MODBUS_STALE_MS:'250',
  });
  try {
    const base = 'http://127.0.0.1:' + processHost.httpPort;
    let current;
    const until = performance.now() + 3000;
    while (performance.now() < until) {
      current = await (await fetch(base + '/state', {signal:AbortSignal.timeout(2000)})).json();
      if (current.modbus?.state === 'listening') break;
      await delay(20);
    }
    assert.equal(current.config.control.source, 'modbus');
    assert.deepEqual(current.config.control.modbus, {host:'127.0.0.1',port:modbusPort,unitId:3,staleMs:250});
    assert.equal(current.modbus.state, 'listening');
    assert.equal(current.modbus.port, modbusPort);
    assert.equal(current.modbus.unitId, 3);
    assert.equal(current.modbus.staleMs, 250);
    return ['environment values seed the first external Modbus configuration'];
  } finally {
    await processHost.stop();
  }
}

async function integratedTest() {
  const processHost = await startIntegrated();
  const base = 'http://127.0.0.1:' + processHost.httpPort;
  const clients = [];
  const state = async () => (await fetch(base + '/state', {signal:AbortSignal.timeout(2000)})).json();
  const command = async body => fetch(base + '/command', {
    method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(body),
    signal:AbortSignal.timeout(2000),
  });
  const waitState = async (predicate, timeoutMs = 3000) => {
    const until = performance.now() + timeoutMs;
    let last;
    while (performance.now() < until) {
      last = await state();
      if (predicate(last)) return last;
      await delay(20);
    }
    throw Error('等待运行状态超时：' + JSON.stringify(last));
  };
  try {
    const initial = await waitState(x => x.modbus?.desired === 'builtin' && x.modbus.state === 'stopped');
    assert.equal(initial.config.control.source, 'builtin');
    assert.equal(initial.modbus.port, null);

    const firstPort = await freeTcpPort();
    const external = structuredClone(initial.config);
    external.control = {source:'modbus',modbus:{host:'127.0.0.1',port:firstPort,unitId:7,staleMs:300}};
    assert.equal((await command({op:'load',config:external})).status, 202);
    let running = await waitState(x => x.modbus?.desired === 'modbus' && x.modbus.state === 'listening' &&
      x.modbus.port === firstPort);
    assert.equal(running.config.control.source, 'modbus');
    assert.equal(running.modbus.host, '127.0.0.1');
    assert.equal(running.modbus.unitId, 7);
    assert.equal(running.modbus.staleMs, 300);
    assert.equal(running.live, false);

    const client = new ModbusTcpClient({port:firstPort, unitId:7, timeoutMs:1000});
    clients.push(client);
    await client.connect();
    const firstSession = 0x55667788;
    await client.writeMultipleRegisters(0, Contract.encodeControl(control({
      sessionId:firstSession, sequence:0, torqueNm:6000,
    })));
    let fb = await waitFeedback(client, x => x.sessionId === firstSession && x.usedSequence === 0 &&
      (x.flags & F.commandUsed) !== 0);
    assert.equal(fb.fault, fault.NONE);
    running = await waitState(x => x.modbus?.sessionActive === true && x.modbus.sessionId === firstSession &&
      x.modbus.fault === 0);
    assert.equal(running.modbus.usedSequence, 0);
    assert.equal(running.live, true);

    assert.equal((await command({op:'pause'})).status, 202);
    await delay(120);
    assert.equal((await state()).live, true, '外部模式下页面暂停命令不得改变模型运行');
    assert.equal((await command({op:'reset'})).status, 202);
    fb = await waitFeedback(client, x => x.sessionId === 0 && x.fault === fault.NO_SESSION &&
      x.simState === profile.simStates.INIT && x.simTimeMs === 0);
    assert.ok((fb.flags & F.fault) !== 0 && (fb.flags & F.sessionActive) === 0);
    running = await waitState(x => x.modbus?.state === 'listening' && x.modbus.sessionActive === false);
    assert.equal(running.live, false);
    const secondSession = 0x66778899;
    await client.writeMultipleRegisters(0, Contract.encodeControl(control({
      sessionId:secondSession, sequence:5, torqueNm:6000,
    })));
    fb = await waitFeedback(client, x => x.sessionId === secondSession && x.usedSequence === 5 &&
      (x.flags & F.commandUsed) !== 0);
    assert.equal(fb.fault, fault.NONE);
    assert.ok(fb.simTimeMs > 0);

    const secondPort = await freeTcpPort();
    const moved = structuredClone(external);
    moved.control.modbus.port = secondPort;
    moved.control.modbus.unitId = 9;
    assert.equal((await command({op:'load',config:moved})).status, 202);
    await waitState(x => x.modbus?.state === 'listening' && x.modbus.port === secondPort &&
      x.modbus.unitId === 9);
    await assert.rejects(() => client.readInputRegisters(), /关闭|未连接|超时/);
    const movedClient = new ModbusTcpClient({port:secondPort, unitId:9, timeoutMs:1000});
    clients.push(movedClient);
    await movedClient.connect();

    const builtin = structuredClone(moved);
    builtin.control = {...builtin.control,source:'builtin'};
    assert.equal((await command({op:'load',config:builtin})).status, 202);
    running = await waitState(x => x.modbus?.desired === 'builtin' && x.modbus.state === 'stopped');
    assert.equal(running.config.control.source, 'builtin');
    assert.equal(running.live, true);
    await assert.rejects(() => movedClient.readInputRegisters(), /关闭|未连接|超时/);

    const dedicated = structuredClone(builtin);
    dedicated.wind = {...dedicated.wind,mode:'live'};
    assert.equal((await command({op:'load',config:dedicated})).status, 202);
    running = await waitState(x => x.modbus?.desired === 'dedicated' && x.modbus.state === 'stopped');
    assert.equal(running.inputState, 'waiting');

    const blockedPort = await freeTcpPort();
    const blocker = net.createServer();
    await new Promise((resolve, reject) => {
      blocker.once('error', reject);
      blocker.listen(blockedPort, '127.0.0.1', resolve);
    });
    try {
      const blocked = structuredClone(builtin);
      blocked.control = {source:'modbus',modbus:{host:'127.0.0.1',port:blockedPort,unitId:4,staleMs:500}};
      assert.equal((await command({op:'load',config:blocked})).status, 202);
      running = await waitState(x => x.modbus?.desired === 'modbus' && x.modbus.state === 'error');
      assert.match(running.modbus.error, /EADDRINUSE|address already in use|占用/i);
      assert.equal(running.live, false);
    } finally {
      await new Promise(resolve => blocker.close(resolve));
    }
    assert.equal((await command({op:'load',config:builtin})).status, 202);
    await waitState(x => x.modbus?.desired === 'builtin' && x.modbus.state === 'stopped');
    return [
      'builtin mode opens no listener','external configuration binds requested host/port/unit/timeout',
      'PLC session and feedback work','page pause is blocked in external mode',
      'reset keeps listener and clears session','port change closes old client',
      'builtin and dedicated inputs stop listener','bind error pauses model without fallback',
    ];
  } finally {
    for (const client of clients) client.close();
    await processHost.stop();
  }
}

async function main() {
  const started = performance.now();
  const protocol = await protocolTests();
  const closedLoop = await closedLoopTest();
  const integrated = await integratedTest();
  const environmentInitial = await environmentInitialTest();
  const summary = {
    result:'pass',
    model:'CCWE87DF',
    transport:'Modbus TCP loopback',
    durationS:Number(((performance.now() - started) / 1000).toFixed(2)),
    protocol,
    closedLoop:closedLoop.checks,
    integrated,
    environmentInitial,
    acknowledgementLatency:closedLoop.acknowledgementLatency,
    controller:closedLoop.controller,
  };
  fs.writeFileSync(path.join(__dirname, 'modbus-results.json'), JSON.stringify(summary, null, 2) + '\n');
  console.log(JSON.stringify(summary, null, 2));
}

main().catch(error => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
