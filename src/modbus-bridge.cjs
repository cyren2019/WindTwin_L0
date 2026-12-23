'use strict';

const Contract = require('./modbus-contract.cjs');

class ModbusBridge {
  constructor({clock, profile = Contract.DEFAULT_PROFILE, seedState = null}) {
    if (!clock || !clock.r || !clock.r.read || typeof clock.r.setCommandFrame !== 'function') {
      throw Error('ModbusBridge 需要 WindTwin 仿真时钟');
    }
    this.clock = clock;
    this.profile = Contract.validateProfile(profile);
    this.seedState = seedState ? structuredClone(seedState) : null;
    this.active = false;
    this.sessionId = 0;
    this.lastSequence = 0;
    this.hasLastSequence = false;
    this.usedSequence = 0;
    this.hasUsedSequence = false;
    this.control = null;
    this.lastAcceptedAt = null;
    this.fault = this.profile.faults.NO_SESSION;
    this.locked = false;
    this.feedbackSequence = 0;
    this.lastRegisters = [];
    this._publish(performance.now());
  }

  _fresh(now) {
    return this.active && this.lastAcceptedAt !== null &&
      now - this.lastAcceptedAt <= this.profile.staleMs && this.fault === this.profile.faults.NONE;
  }

  _pause() {
    this.clock.live = false;
  }

  _resume(now) {
    this.clock.live = true;
    this.clock.epoch = now - this.clock.r.k * this.clock.r.config.numerics.step_s * 1000;
  }

  _clearSession() {
    this.active = false;
    this.sessionId = 0;
    this.lastSequence = 0;
    this.hasLastSequence = false;
    this.usedSequence = 0;
    this.hasUsedSequence = false;
    this.control = null;
    this.lastAcceptedAt = null;
    this.locked = false;
  }

  _publish(now = performance.now()) {
    const state = this.clock.r.read();
    const fresh = this._fresh(now);
    const running = this.active && this.clock.live && !this.clock.error &&
      this.fault === this.profile.faults.NONE;
    let flags = this.profile.feedbackBits.coherent;
    if (this.active) flags |= this.profile.feedbackBits.sessionActive;
    if (fresh) flags |= this.profile.feedbackBits.fresh;
    if (this.active && this.control?.enabled) flags |= this.profile.feedbackBits.enabled;
    if (this.active && this.hasUsedSequence && this.usedSequence === this.lastSequence &&
        this.fault === this.profile.faults.NONE) flags |= this.profile.feedbackBits.commandUsed;
    if (running) flags |= this.profile.feedbackBits.modelRunning;
    if (running && state.p > 0 && state.rpm > 0 && state.grpm > 0) {
      flags |= this.profile.feedbackBits.modelGenerating;
    }
    if (this.fault !== this.profile.faults.NONE) flags |= this.profile.feedbackBits.fault;
    let simState = this.profile.simStates.INIT;
    if (!this.active && this.fault === this.profile.faults.NO_SESSION) simState = this.profile.simStates.INIT;
    else if (this.fault !== this.profile.faults.NONE) simState = this.profile.simStates.FAULT;
    else if (running) simState = this.profile.simStates.RUNNING;
    else if (this.active) simState = this.profile.simStates.READY;
    this.feedbackSequence = (this.feedbackSequence + 1) >>> 0;
    this.lastRegisters = Contract.encodeFeedback({
      sessionId: this.active ? this.sessionId : 0,
      feedbackSequence: this.feedbackSequence,
      usedSequence: this.hasUsedSequence ? this.usedSequence : 0,
      flags,
      fault: this.fault,
      simState,
      state,
    }, this.profile);
  }

  _reject(now, fault, exceptionCode) {
    this.fault = fault;
    this._pause();
    this._publish(now);
    return {exceptionCode, applied: false};
  }

  _activate(decoded, now) {
    const wind = this.clock.r.config.wind;
    if (wind.mode === 'live' || (wind.mode === 'csv' && wind.rows?.[0]?.length === 6)) {
      return this._reject(now, this.profile.faults.WIND_MODE_CONFLICT, Contract.EXCEPTIONS.SERVER_DEVICE_FAILURE);
    }
    try {
      const config = structuredClone(this.clock.r.config);
      this.clock.apply({op: 'load', config}, now);
      if (this.seedState) this.clock.r.restoreState(structuredClone(this.seedState));
      this.clock.r.setCommandFrame(decoded);
      this._clearSession();
      this.active = true;
      this.sessionId = decoded.sessionId;
      this.lastSequence = decoded.sequence;
      this.hasLastSequence = true;
      this.control = decoded;
      this.lastAcceptedAt = now;
      this.fault = this.profile.faults.NONE;
      if (decoded.enabled) this._resume(now);
      else this._pause();
      this._publish(now);
      return {exceptionCode: null, applied: true};
    } catch (error) {
      const config = structuredClone(this.clock.r.config);
      try {
        this.clock.apply({op: 'load', config}, now);
      } catch (_) {
        this.clock.live = false;
      }
      this._clearSession();
      this.fault = this.profile.faults.SEED_RESTORE_FAILED;
      this.locked = true;
      this._pause();
      this._publish(now);
      return {exceptionCode: Contract.EXCEPTIONS.SERVER_DEVICE_FAILURE, applied: false, error: error.message};
    }
  }

  _accept(decoded, now) {
    this.lastSequence = decoded.sequence;
    this.hasLastSequence = true;
    this.control = decoded;
    this.lastAcceptedAt = now;
    this.fault = this.profile.faults.NONE;
    this.locked = false;
    this.clock.r.setCommandFrame(decoded);
    if (decoded.enabled) {
      if (!this.clock.live) this._resume(now);
    } else this._pause();
    this._publish(now);
    return {exceptionCode: null, applied: true};
  }

  writeControl(registers, now = performance.now()) {
    let decoded;
    try {
      decoded = Contract.decodeControl(registers, this.profile);
    } catch (error) {
      this.fault = this.profile.faults.INVALID_COMMAND;
      this._pause();
      this._publish(now);
      return {exceptionCode: Contract.EXCEPTIONS.ILLEGAL_DATA_VALUE, applied: false, error: error.message};
    }
    if (decoded.sessionId === 0) {
      return this._reject(now, this.profile.faults.INVALID_COMMAND, Contract.EXCEPTIONS.ILLEGAL_DATA_VALUE);
    }
    if (!this.profile.acceptedPlcStates.includes(decoded.plcState) ||
        !this.profile.acceptedControlModes.includes(decoded.controlMode)) {
      return this._reject(now, this.profile.faults.STATE_OR_MODE, Contract.EXCEPTIONS.ILLEGAL_DATA_VALUE);
    }
    if (!this.active || decoded.sessionId !== this.sessionId) return this._activate(decoded, now);
    if (this.locked) return {exceptionCode: null, applied: false, reason: 'session_locked'};
    if (decoded.sequence === this.lastSequence) {
      this.fault = this.profile.faults.DUPLICATE_SEQUENCE;
      this.locked = true;
      this._pause();
      this._publish(now);
      return {exceptionCode: null, applied: false, reason: 'duplicate_sequence'};
    }
    const expected = (this.lastSequence + 1) >>> 0;
    if (decoded.sequence !== expected) {
      this.fault = this.profile.faults.SEQUENCE_ORDER;
      this.locked = true;
      this._pause();
      this._publish(now);
      return {exceptionCode: null, applied: false, reason: 'sequence_order'};
    }
    return this._accept(decoded, now);
  }

  sync(now = performance.now()) {
    if (!this.active) return;
    if (this.clock.error && this.fault !== this.profile.faults.MODEL_ERROR) {
      this.fault = this.profile.faults.MODEL_ERROR;
      this.locked = true;
      this._pause();
      this._publish(now);
      return;
    }
    if (this.fault === this.profile.faults.NONE && now - this.lastAcceptedAt > this.profile.staleMs) {
      this.fault = this.profile.faults.COMMAND_TIMEOUT;
      this._pause();
      this._publish(now);
    }
  }

  beforeTick(now = performance.now()) {
    this.sync(now);
  }

  afterTick(beforeStepCount, now = performance.now()) {
    if (this.clock.error) {
      this.sync(now);
      return;
    }
    if (this.active && this.clock.live && this.control && !this.locked &&
        this.fault === this.profile.faults.NONE && this._fresh(now) &&
        this.clock.r.k !== beforeStepCount) {
      this.usedSequence = this.lastSequence;
      this.hasUsedSequence = true;
    }
    if (this.clock.r.k !== beforeStepCount) this._publish(now);
  }

  readInputRegisters(now = performance.now()) {
    this.sync(now);
    return this.lastRegisters.slice();
  }

  onModelReloaded(now = performance.now()) {
    this._clearSession();
    this.seedState = null;
    this.fault = this.profile.faults.NO_SESSION;
    this._pause();
    this._publish(now);
  }

  inspect() {
    return {
      active:this.active,
      sessionId:this.sessionId,
      lastSequence:this.hasLastSequence ? this.lastSequence : null,
      usedSequence:this.hasUsedSequence ? this.usedSequence : null,
      fault:this.fault,
      locked:this.locked,
      feedbackSequence:this.feedbackSequence,
    };
  }
}

module.exports = ModbusBridge;
