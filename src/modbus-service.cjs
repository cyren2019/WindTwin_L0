'use strict';

const Contract = require('./modbus-contract.cjs');
const ModbusBridge = require('./modbus-bridge.cjs');
const {ModbusTcpServer} = require('./modbus-tcp-server.cjs');

function isDedicatedInput(config) {
  return config.wind.mode === 'live' || (config.wind.mode === 'csv' && config.wind.rows?.[0]?.length === 6);
}

function effectiveMode(config) {
  if (isDedicatedInput(config)) return 'dedicated';
  return config.control.source === 'modbus' ? 'modbus' : 'builtin';
}

class ModbusService {
  constructor({clock, profile = Contract.DEFAULT_PROFILE, onError = () => {}, onListening = () => {}}) {
    this.clock = clock;
    this.baseProfile = Contract.validateProfile(profile);
    this.onError = onError;
    this.onListening = onListening;
    this.server = null;
    this.bridge = null;
    this.generation = 0;
    this.queue = Promise.resolve();
    this.status = {
      desired: 'builtin',
      state: 'stopped',
      host: null,
      port: null,
      unitId: null,
      staleMs: null,
      error: null,
      sessionActive: false,
      sessionId: 0,
      lastSequence: null,
      usedSequence: null,
      fault: null,
      locked: false,
      feedbackSequence: null,
    };
  }

  effectiveMode() {
    return effectiveMode(this.clock.r.config);
  }

  isModbusMode() {
    return this.effectiveMode() === 'modbus';
  }

  _setStatus(next) {
    this.status = {...this.status, ...next};
  }

  _profileFor(config) {
    return Contract.validateProfile({
      ...this.baseProfile,
      unitId: config.control.modbus.unitId,
      staleMs: config.control.modbus.staleMs,
    });
  }

  _baseStatus(mode, config, next = {}) {
    return {
      desired: mode,
      state: 'stopped',
      host: mode === 'modbus' ? config.control.modbus.host : null,
      port: mode === 'modbus' ? config.control.modbus.port : null,
      unitId: config.control.modbus.unitId,
      staleMs: config.control.modbus.staleMs,
      error: null,
      sessionActive: false,
      sessionId: 0,
      lastSequence: null,
      usedSequence: null,
      fault: null,
      locked: false,
      feedbackSequence: null,
      ...next,
    };
  }

  async _stopActive() {
    const server = this.server;
    this.server = null;
    this.bridge = null;
    if (server) await server.stop();
  }

  reconcile(config, now = performance.now()) {
    const generation = ++this.generation;
    const mode = effectiveMode(config);
    if (mode === 'modbus') {
      this.clock.live = false;
      this._setStatus(this._baseStatus(mode, config, {state:'starting'}));
    } else {
      this._setStatus(this._baseStatus(mode, config));
    }
    const task = async () => {
      await this._stopActive();
      if (generation !== this.generation) return;
      if (mode !== 'modbus') {
        this._setStatus(this._baseStatus(mode, config));
        return;
      }
      this._setStatus(this._baseStatus(mode, config, {state:'starting'}));
      let profile;
      try {
        profile = this._profileFor(config);
      } catch (error) {
        this.clock.live = false;
        this._setStatus(this._baseStatus(mode, config, {state:'error', error:error.message}));
        this.onError('Modbus 配置无效：' + error.message);
        return;
      }
      const bridge = new ModbusBridge({clock:this.clock, profile});
      const server = new ModbusTcpServer({
        bridge,
        host:config.control.modbus.host,
        port:config.control.modbus.port,
        unitId:profile.unitId,
      });
      try {
        const address = await server.start();
        if (generation !== this.generation) {
          await server.stop();
          return;
        }
        this.server = server;
        this.bridge = bridge;
        this.clock.live = false;
        this._setStatus(this._baseStatus(mode, config, {
          state:'listening',
          host:address.host,
          port:address.port,
        }));
        this.onListening(this.snapshot());
      } catch (error) {
        server.stop().catch(() => {});
        this.clock.live = false;
        this._setStatus(this._baseStatus(mode, config, {state:'error', error:error.message}));
        this.onError('Modbus 监听失败：' + error.message);
      }
    };
    this.queue = this.queue.then(task, task);
    return this.queue;
  }

  onReset(config, now = performance.now()) {
    const mode = effectiveMode(config);
    if (mode !== 'modbus') return;
    this.clock.live = false;
    if (this.bridge) this.bridge.onModelReloaded(now);
  }

  beforeTick(now = performance.now()) {
    if (this.bridge) this.bridge.beforeTick(now);
  }

  afterTick(beforeStepCount, now = performance.now()) {
    if (this.bridge) this.bridge.afterTick(beforeStepCount, now);
  }

  snapshot() {
    const status = {...this.status};
    if (this.bridge && status.state === 'listening') {
      const inspection = this.bridge.inspect();
      status.sessionActive = inspection.active;
      status.sessionId = inspection.sessionId;
      status.lastSequence = inspection.lastSequence;
      status.usedSequence = inspection.usedSequence;
      status.fault = inspection.fault;
      status.locked = inspection.locked;
      status.feedbackSequence = inspection.feedbackSequence;
    }
    return status;
  }

  async close() {
    ++this.generation;
    await this._stopActive();
  }
}

module.exports = {ModbusService, effectiveMode, isDedicatedInput};
