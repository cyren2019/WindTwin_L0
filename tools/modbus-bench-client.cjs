'use strict';

/*
 * Reference Modbus TCP "PLC" for the CCWE87DF grid-connected bench.
 * It reads the virtual sensors, closes a speed-control pitch loop and an
 * MPPT-style torque loop, and records the command-to-used acknowledgement.
 */

const fs = require('node:fs');
const path = require('node:path');
const {parseArgs} = require('node:util');
const {setTimeout:delay} = require('node:timers/promises');
const Contract = require('../src/modbus-contract.cjs');
const {ModbusTcpClient} = require('../src/modbus-client.cjs');

const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const round = (x, digits = 3) => Number(x.toFixed(digits));
const F = Contract.DEFAULT_PROFILE.feedbackBits;
const faults = Contract.DEFAULT_PROFILE.faults;

function distribution(values) {
  if (!values.length) return {count:0};
  const sorted = [...values].sort((a, b) => a - b);
  const quantile = p => sorted[Math.max(0, Math.ceil(sorted.length * p) - 1)];
  return {count:sorted.length, p50_ms:round(quantile(.5)), p99_ms:round(quantile(.99)), max_ms:round(sorted.at(-1))};
}

async function connectWithRetry(client, retryMs) {
  const until = performance.now() + retryMs;
  let lastError;
  while (performance.now() < until) {
    try {
      return await client.connect();
    } catch (error) {
      lastError = error;
      await delay(50);
    }
  }
  throw Error('无法连接 Modbus Server：' + (lastError?.message ?? '超时'));
}

function pitchTorqueControl(feedback, state, settings, dt) {
  const omega = feedback.rotorRpm * 2 * Math.PI / 60;
  const torqueNm = clamp(settings.torqueGain * omega * omega, 0, settings.torqueMaxNm);
  const error = feedback.rotorRpm - settings.targetRpm;
  if (error > 0) state.integral = clamp(state.integral + error * dt, 0, settings.integralMaxDegPerRpm);
  else state.integral = clamp(state.integral + error * dt * 0.8, 0, settings.integralMaxDegPerRpm);
  const pitchDeg = clamp(settings.kp * error + settings.ki * state.integral, 0, settings.pitchMaxDeg);
  return {pitchDeg:[pitchDeg, pitchDeg, pitchDeg], torqueNm};
}

async function main() {
  const {values} = parseArgs({options:{
    host:{type:'string', default:'127.0.0.1'},
    port:{type:'string', default:process.env.WT_MODBUS_PORT||'1502'},
    'unit-id':{type:'string', default:'1'},
    session:{type:'string'},
    seconds:{type:'string', default:'18'},
    'poll-ms':{type:'string', default:'50'},
    'target-rpm':{type:'string', default:'17.5'},
    kp:{type:'string', default:'6'},
    ki:{type:'string', default:'2'},
    'torque-gain':{type:'string', default:'2350'},
    'torque-max':{type:'string', default:'8036.6'},
    output:{type:'string'},
    trace:{type:'string'},
    help:{type:'boolean'},
  }});
  if (values.help) {
    console.log('node tools/modbus-bench-client.cjs [--host 127.0.0.1] [--port 1502] [--unit-id 1] ' +
      '[--session 305419896] [--seconds 18] [--poll-ms 50] [--output result.json] [--trace trace.csv]');
    return;
  }
  const port = Number(values.port), unitId = Number(values['unit-id']);
  const seconds = Number(values.seconds), pollMs = Number(values['poll-ms']);
  const sessionId = values.session === undefined
    ? ((Date.now() % 0xffffffff) || 1) >>> 0
    : Number(values.session) >>> 0;
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !Number.isInteger(unitId) || unitId < 0 || unitId > 255) {
    throw Error('端口或 Unit ID 无效');
  }
  if (!(seconds > 0 && seconds <= 600) || !Number.isInteger(pollMs) || pollMs < 10 || pollMs > 1000) {
    throw Error('seconds 或 poll-ms 无效');
  }
  if (sessionId === 0) throw Error('session 需为非零 UINT32');
  const settings = {
    targetRpm:Number(values['target-rpm']),
    kp:Number(values.kp),
    ki:Number(values.ki),
    torqueGain:Number(values['torque-gain']),
    torqueMaxNm:Number(values['torque-max']),
    pitchMaxDeg:25,
    integralMaxDegPerRpm:25,
  };
  if (!Object.values(settings).every(Number.isFinite)) throw Error('控制器参数无效');

  const client = new ModbusTcpClient({host:values.host, port, unitId, timeoutMs:1000});
  await connectWithRetry(client, 5000);
  const trace = [];
  const sent = new Map();
  const latencies = [];
  const stats = {
    reads:0, writes:0, ackCount:0, missingAck:0, faultResponses:0,
    badVersion:0, badSessionEcho:0, invalidFrames:0,
    pitchCommandMin:Infinity, pitchCommandMax:-Infinity,
    pitchActualMin:Infinity, pitchActualMax:-Infinity,
    torqueCommandMin:Infinity, torqueCommandMax:-Infinity,
    torqueActualMin:Infinity, torqueActualMax:-Infinity,
    rotorMin:Infinity, rotorMax:-Infinity, powerMax:-Infinity,
    ackFlags:0,
  };
  const controller = {integral:0};
  const begin = performance.now();
  let sequence = 0;
  let lastFeedback = null;

  async function readFeedback() {
    const registers = await client.readInputRegisters(0, 24);
    const feedback = Contract.decodeFeedback(registers);
    stats.reads++;
    if (feedback.protocolVersion !== Contract.DEFAULT_PROFILE.protocolVersion) stats.badVersion++;
    return feedback;
  }

  async function sendCommand(command) {
    const registers = Contract.encodeControl({
      sessionId,
      sequence,
      plcState:Contract.DEFAULT_PROFILE.plcStates.GRID_CONNECTED_CLOSED_LOOP,
      controlMode:Contract.DEFAULT_PROFILE.controlModes.CLOSED_LOOP,
      quality:Contract.DEFAULT_PROFILE.commandBits.valid | Contract.DEFAULT_PROFILE.commandBits.enable,
      pitchDeg:command.pitchDeg,
      torqueNm:command.torqueNm,
      plcTimestampMs:Math.round(performance.now() - begin),
    }, Contract.DEFAULT_PROFILE);
    try {
      await client.writeMultipleRegisters(0, registers);
    } catch (error) {
      stats.faultResponses++;
      throw error;
    }
    stats.writes++;
    sent.set(sequence, {
      at:performance.now(),
      pitchDeg:command.pitchDeg[0],
      torqueNm:command.torqueNm,
    });
  }

  try {
    const initial = await readFeedback();
    if (initial.fault !== faults.NO_SESSION || initial.sessionId !== 0) {
      throw Error('台架客户端要求 Server 从空闲状态开始；当前已有会话或尚未就绪');
    }
    let command = pitchTorqueControl(initial, controller, settings, pollMs / 1000);
    await sendCommand(command);
    let nextPoll = performance.now() + pollMs;

    while (true) {
      const wait = Math.max(0, nextPoll - performance.now());
      if (wait > 0) await delay(Math.max(1, wait));
      nextPoll += pollMs;
      const feedback = await readFeedback();
      const now = performance.now();
      if (feedback.protocolVersion !== Contract.DEFAULT_PROFILE.protocolVersion) {
        throw Error('反馈协议版本不匹配');
      }
      if (feedback.sessionId !== sessionId) {
        stats.badSessionEcho++;
        throw Error('反馈未回显当前会话号');
      }
      if (feedback.fault !== faults.NONE) {
        stats.faultResponses++;
        throw Error('反馈故障码 ' + feedback.fault);
      }
      if ((feedback.flags & F.coherent) === 0) stats.invalidFrames++;
      stats.ackFlags |= feedback.flags;

      if (feedback.usedSequence !== sequence || (feedback.flags & F.commandUsed) === 0) {
        // Keep the same command until the model has actually stepped with it.
        continue;
      }
      const pending = sent.get(sequence);
      if (pending) {
        const latency = now - pending.at;
        latencies.push(latency);
        stats.ackCount++;
        sent.delete(sequence);
        const commandUsed = pending;
        stats.pitchCommandMin = Math.min(stats.pitchCommandMin, commandUsed.pitchDeg);
        stats.pitchCommandMax = Math.max(stats.pitchCommandMax, commandUsed.pitchDeg);
        stats.torqueCommandMin = Math.min(stats.torqueCommandMin, commandUsed.torqueNm);
        stats.torqueCommandMax = Math.max(stats.torqueCommandMax, commandUsed.torqueNm);
        trace.push({
          wall_ms:round(now - begin),
          feedback_sequence:feedback.feedbackSequence,
          used_sequence:feedback.usedSequence,
          command_sequence:sequence,
          flags:feedback.flags,
          fault:feedback.fault,
          rotor_rpm:feedback.rotorRpm,
          generator_rpm:feedback.generatorRpm,
          pitch_command_deg:round(commandUsed.pitchDeg, 2),
          pitch_actual_deg:round(feedback.pitchDeg.reduce((a, b) => a + b, 0) / 3, 2),
          torque_command_nm:round(commandUsed.torqueNm, 1),
          torque_actual_nm:feedback.torqueNm,
          power_w:feedback.activePowerW,
          wind_ms:feedback.windMs,
          sim_time_ms:feedback.simTimeMs,
          ack_latency_ms:round(latency),
        });
      }
      const averagePitch = feedback.pitchDeg.reduce((a, b) => a + b, 0) / 3;
      stats.pitchActualMin = Math.min(stats.pitchActualMin, averagePitch);
      stats.pitchActualMax = Math.max(stats.pitchActualMax, averagePitch);
      stats.torqueActualMin = Math.min(stats.torqueActualMin, feedback.torqueNm);
      stats.torqueActualMax = Math.max(stats.torqueActualMax, feedback.torqueNm);
      stats.rotorMin = Math.min(stats.rotorMin, feedback.rotorRpm);
      stats.rotorMax = Math.max(stats.rotorMax, feedback.rotorRpm);
      stats.powerMax = Math.max(stats.powerMax, feedback.activePowerW);
      lastFeedback = feedback;
      if (now - begin >= seconds * 1000) break;
      command = pitchTorqueControl(feedback, controller, settings, pollMs / 1000);
      sequence = (sequence + 1) >>> 0;
      if (sequence === 0) {
        // A wrapped session needs a new session number before sequence zero is reused.
        throw Error('会话内指令序号已回绕，请建立新会话');
      }
      await sendCommand(command);
    }
  } finally {
    stats.missingAck += sent.size;
    client.close();
  }

  const requiredFlags = F.coherent | F.sessionActive | F.fresh | F.enabled | F.commandUsed |
    F.modelRunning | F.modelGenerating;
  const requiredCovered = (stats.ackFlags & requiredFlags) === requiredFlags;
  const pitchCommandRange = stats.pitchCommandMax - stats.pitchCommandMin;
  const pitchActualRange = stats.pitchActualMax - stats.pitchActualMin;
  const torqueCommandRange = stats.torqueCommandMax - stats.torqueCommandMin;
  const torqueActualRange = stats.torqueActualMax - stats.torqueActualMin;
  const finalRpmError = Math.abs(lastFeedback.rotorRpm - settings.targetRpm);
  const checks = {
    exactSessionUsedAck:stats.missingAck === 0 && stats.ackCount === stats.writes,
    allFeedbackFlagsObserved:requiredCovered,
    noProtocolOrFaultErrors:stats.badVersion === 0 && stats.badSessionEcho === 0 &&
      stats.faultResponses === 0 && stats.invalidFrames === 0,
    pitchLoopClosed:pitchCommandRange > 2 && pitchActualRange > 2 && lastFeedback.pitchDeg.every(x => x > 4),
    torqueLoopClosed:torqueCommandRange > 500 && torqueActualRange > 500,
    finalSpeedNearTarget:finalRpmError < 0.5,
    finalPowerPositive:lastFeedback.activePowerW > 1_300_000,
  };
  const summary = {
    model:'CCWE87DF',
    transport:{host:values.host, port, unitId},
    sessionId,
    durationWallS:round((performance.now() - begin) / 1000),
    pollMs,
    commands:{writes:stats.writes, usedAcks:stats.ackCount, missingAck:stats.missingAck, lastSequence:sequence},
    feedback:{reads:stats.reads, usedFlags:stats.ackFlags, faultResponses:stats.faultResponses},
    acknowledgementLatency:distribution(latencies),
    controller:{
      targetRpm:settings.targetRpm,
      kp:settings.kp,
      ki:settings.ki,
      torqueGain:settings.torqueGain,
      torqueMaxNm:settings.torqueMaxNm,
      pitchCommandRangeDeg:round(pitchCommandRange),
      pitchActualRangeDeg:round(pitchActualRange),
      torqueCommandRangeNm:round(torqueCommandRange),
      torqueActualRangeNm:round(torqueActualRange),
      rotorMinRpm:round(stats.rotorMin),
      rotorMaxRpm:round(stats.rotorMax),
      finalRotorRpm:round(lastFeedback.rotorRpm),
      finalRpmError:round(finalRpmError),
      finalPitchDeg:lastFeedback.pitchDeg.map(x => round(x, 2)),
      finalTorqueNm:round(lastFeedback.torqueNm, 1),
      finalPowerW:lastFeedback.activePowerW,
      finalSimTimeMs:lastFeedback.simTimeMs,
    },
    checks,
    passed:Object.values(checks).every(Boolean),
  };
  if (values.output) {
    fs.mkdirSync(path.dirname(path.resolve(values.output)), {recursive:true});
    fs.writeFileSync(values.output, JSON.stringify(summary, null, 2) + '\n');
  }
  if (values.trace) {
    fs.mkdirSync(path.dirname(path.resolve(values.trace)), {recursive:true});
    const columns = trace.length ? Object.keys(trace[0]) : [];
    const csv = [columns.join(','), ...trace.map(row => columns.map(key => row[key]).join(','))].join('\n');
    fs.writeFileSync(values.trace, csv + (columns.length ? '\n' : ''));
  }
  console.log(JSON.stringify(summary, null, 2));
  if (!summary.passed) process.exitCode = 2;
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
