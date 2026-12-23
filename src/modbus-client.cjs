'use strict';

const net = require('node:net');

class ModbusException extends Error {
  constructor(functionCode, code) {
    super('Modbus 异常响应：功能码 0x' + functionCode.toString(16) + '，异常码 0x' + code.toString(16));
    this.name = 'ModbusException';
    this.functionCode = functionCode;
    this.code = code;
  }
}

class ModbusTcpClient {
  constructor({host = '127.0.0.1', port = 1502, unitId = 1, timeoutMs = 1000} = {}) {
    this.host = host;
    this.port = port;
    this.unitId = unitId;
    this.timeoutMs = timeoutMs;
    this.socket = null;
    this.connected = false;
    this.transactionId = 0;
    this.incoming = Buffer.alloc(0);
    this.pending = null;
    this.queue = Promise.resolve();
  }

  connect() {
    if (this.connected) return Promise.resolve(this);
    return new Promise((resolve, reject) => {
      const socket = net.createConnection({host:this.host, port:this.port});
      this.socket = socket;
      const failed = error => reject(error);
      socket.once('error', failed);
      socket.once('connect', () => {
        socket.off('error', failed);
        socket.setNoDelay(true);
        this.connected = true;
        socket.on('data', chunk => this._data(chunk));
        socket.on('error', error => this._closed(error));
        socket.on('close', () => this._closed(Error('Modbus TCP 连接已关闭')));
        resolve(this);
      });
    });
  }

  close() {
    this.connected = false;
    if (this.socket) this.socket.destroy();
    this.socket = null;
  }

  _closed(error) {
    if (!this.connected && !this.pending) return;
    this.connected = false;
    if (this.pending) {
      const pending = this.pending;
      this.pending = null;
      clearTimeout(pending.timer);
      pending.reject(error);
    }
  }

  _data(chunk) {
    this.incoming = this.incoming.length ? Buffer.concat([this.incoming, chunk]) : Buffer.from(chunk);
    while (this.incoming.length >= 7) {
      const length = this.incoming.readUInt16BE(4);
      if (this.incoming.readUInt16BE(2) !== 0 || length < 2 || length > 254) {
        this._closed(Error('Modbus 响应 MBAP 无效'));
        this.close();
        return;
      }
      const total = 6 + length;
      if (this.incoming.length < total) return;
      const frame = this.incoming.subarray(0, total);
      this.incoming = this.incoming.subarray(total);
      if (!this.pending) continue;
      const pending = this.pending;
      this.pending = null;
      clearTimeout(pending.timer);
      if (frame.readUInt16BE(0) !== pending.transactionId || frame[6] !== this.unitId) {
        pending.reject(Error('Modbus 响应的事务号或 Unit ID 不匹配'));
        continue;
      }
      pending.resolve(Buffer.from(frame.subarray(7)));
    }
  }

  _send(pdu) {
    if (!this.connected || !this.socket) return Promise.reject(Error('Modbus TCP 未连接'));
    const transactionId = (this.transactionId + 1) & 0xffff;
    this.transactionId = transactionId;
    const header = Buffer.alloc(7);
    header.writeUInt16BE(transactionId, 0);
    header.writeUInt16BE(0, 2);
    header.writeUInt16BE(pdu.length + 1, 4);
    header[6] = this.unitId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending = null;
        this._closed(Error('Modbus TCP 响应超时'));
        this.close();
      }, this.timeoutMs);
      this.pending = {transactionId, timer, resolve, reject};
      this.socket.write(Buffer.concat([header, pdu]));
    });
  }

  requestPdu(pdu) {
    const run = this.queue.then(() => this._send(pdu));
    this.queue = run.catch(() => {});
    return run;
  }

  async readInputRegisters(address = 0, quantity = 24) {
    const pdu = Buffer.alloc(5);
    pdu[0] = 0x04;
    pdu.writeUInt16BE(address, 1);
    pdu.writeUInt16BE(quantity, 3);
    const response = await this.requestPdu(pdu);
    if (response[0] === 0x84) throw new ModbusException(0x04, response[1]);
    if (response[0] !== 0x04 || response[1] !== quantity * 2 || response.length !== 2 + quantity * 2) {
      throw Error('Modbus FC04 响应长度无效');
    }
    const registers = new Array(quantity);
    for (let i = 0; i < quantity; i++) registers[i] = response.readUInt16BE(2 + i * 2);
    return registers;
  }

  async writeMultipleRegisters(address, registers) {
    if (!Array.isArray(registers) || registers.length === 0 || registers.length > 123) {
      throw Error('FC16 寄存器数量无效');
    }
    const pdu = Buffer.alloc(6 + registers.length * 2);
    pdu[0] = 0x10;
    pdu.writeUInt16BE(address, 1);
    pdu.writeUInt16BE(registers.length, 3);
    pdu[5] = registers.length * 2;
    for (let i = 0; i < registers.length; i++) pdu.writeUInt16BE(registers[i] & 0xffff, 6 + i * 2);
    const response = await this.requestPdu(pdu);
    if (response[0] === 0x90) {
      const error = new ModbusException(0x10, response[1]);
      error.writeAck = false;
      throw error;
    }
    if (response[0] !== 0x10 || response.length !== 5 ||
        response.readUInt16BE(1) !== address || response.readUInt16BE(3) !== registers.length) {
      throw Error('Modbus FC16 响应无效');
    }
    return {address, quantity:registers.length};
  }
}

module.exports = {ModbusTcpClient, ModbusException};
