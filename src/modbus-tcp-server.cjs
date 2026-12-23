'use strict';

const net = require('node:net');
const Contract = require('./modbus-contract.cjs');

const {FUNCTION_CODES: FC, EXCEPTIONS} = Contract;

function exceptionPdu(functionCode, code) {
  return Buffer.from([(functionCode & 0x7f) | 0x80, code]);
}

class ModbusTcpServer {
  constructor({
    bridge,
    host = '127.0.0.1',
    port = 1502,
    unitId = Contract.DEFAULT_PROFILE.unitId,
    idleTimeoutMs = 30000,
    maxConnections = 32,
    onError = error => console.error(error.message),
  }) {
    if (!bridge || typeof bridge.readInputRegisters !== 'function' || typeof bridge.writeControl !== 'function') {
      throw Error('ModbusTcpServer 需要 ModbusBridge');
    }
    if (!Number.isInteger(unitId) || unitId < 0 || unitId > 255) throw Error('Unit ID 需为 0～255');
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw Error('Modbus 端口无效');
    this.bridge = bridge;
    this.host = host;
    this.port = port;
    this.unitId = unitId;
    this.idleTimeoutMs = idleTimeoutMs;
    this.maxConnections = maxConnections;
    this.onError = onError;
    this.sockets = new Set();
    this.server = null;
  }

  start() {
    if (this.server) return Promise.reject(Error('Modbus Server 已启动'));
    return new Promise((resolve, reject) => {
      const server = net.createServer({pauseOnConnect:false}, socket => this._connected(socket));
      this.server = server;
      const failed = error => {
        this.server = null;
        reject(error);
      };
      server.once('error', failed);
      server.listen({host:this.host, port:this.port}, () => {
        server.off('error', failed);
        server.on('error', error => this.onError(error));
        const address = server.address();
        this.port = address.port;
        resolve({host:address.address, port:address.port});
      });
    });
  }

  stop() {
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
    if (!this.server) return Promise.resolve();
    const server = this.server;
    this.server = null;
    return new Promise(resolve => server.close(() => resolve()));
  }

  _connected(socket) {
    if (this.sockets.size >= this.maxConnections) {
      socket.destroy();
      return;
    }
    this.sockets.add(socket);
    socket.setNoDelay(true);
    socket.setTimeout(this.idleTimeoutMs, () => socket.destroy());
    let incoming = Buffer.alloc(0);
    socket.on('data', chunk => {
      incoming = incoming.length ? Buffer.concat([incoming, chunk]) : Buffer.from(chunk);
      if (incoming.length > 1024) {
        socket.destroy();
        return;
      }
      try {
        while (incoming.length >= 7) {
          const transactionId = incoming.readUInt16BE(0);
          const protocolId = incoming.readUInt16BE(2);
          const length = incoming.readUInt16BE(4);
          if (protocolId !== 0 || length < 2 || length > 254) {
            socket.destroy();
            return;
          }
          const total = 6 + length;
          if (incoming.length < total) break;
          const frame = incoming.subarray(0, total);
          incoming = incoming.subarray(total);
          const unitId = frame[6];
          const pdu = frame.subarray(7);
          const response = this._handlePdu(unitId, pdu, performance.now());
          if (!response) continue;
          const header = Buffer.alloc(7);
          header.writeUInt16BE(transactionId, 0);
          header.writeUInt16BE(0, 2);
          header.writeUInt16BE(response.length + 1, 4);
          header[6] = unitId;
          socket.write(Buffer.concat([header, response]));
        }
      } catch (error) {
        this.onError(error);
        socket.destroy();
      }
    });
    const release = () => this.sockets.delete(socket);
    socket.on('close', release);
    socket.on('error', release);
  }

  _handlePdu(unitId, pdu, now) {
    if (pdu.length === 0) return exceptionPdu(0, EXCEPTIONS.ILLEGAL_FUNCTION);
    const functionCode = pdu[0];
    if (unitId !== this.unitId) return exceptionPdu(functionCode, EXCEPTIONS.GATEWAY_TARGET_FAILED);
    if (functionCode === FC.READ_INPUT_REGISTERS) {
      if (pdu.length !== 5) return exceptionPdu(functionCode, EXCEPTIONS.ILLEGAL_DATA_VALUE);
      const address = pdu.readUInt16BE(1);
      const quantity = pdu.readUInt16BE(3);
      if (address !== 0 || quantity !== 24) return exceptionPdu(functionCode, EXCEPTIONS.ILLEGAL_DATA_ADDRESS);
      let registers;
      try {
        registers = this.bridge.readInputRegisters(now);
      } catch (error) {
        this.onError(error);
        return exceptionPdu(functionCode, EXCEPTIONS.SERVER_DEVICE_FAILURE);
      }
      const response = Buffer.alloc(2 + registers.length * 2);
      response[0] = functionCode;
      response[1] = registers.length * 2;
      for (let i = 0; i < registers.length; i++) response.writeUInt16BE(registers[i] & 0xffff, 2 + i * 2);
      return response;
    }
    if (functionCode === FC.WRITE_MULTIPLE_REGISTERS) {
      if (pdu.length < 6) return exceptionPdu(functionCode, EXCEPTIONS.ILLEGAL_DATA_VALUE);
      const address = pdu.readUInt16BE(1);
      const quantity = pdu.readUInt16BE(3);
      const byteCount = pdu[5];
      if (address !== 0 || quantity !== 16) return exceptionPdu(functionCode, EXCEPTIONS.ILLEGAL_DATA_ADDRESS);
      if (byteCount !== quantity * 2 || pdu.length !== 6 + byteCount) {
        return exceptionPdu(functionCode, EXCEPTIONS.ILLEGAL_DATA_VALUE);
      }
      const registers = [];
      for (let i = 0; i < quantity; i++) registers.push(pdu.readUInt16BE(6 + i * 2));
      let result;
      try {
        result = this.bridge.writeControl(registers, now);
      } catch (error) {
        this.onError(error);
        return exceptionPdu(functionCode, EXCEPTIONS.SERVER_DEVICE_FAILURE);
      }
      if (result.exceptionCode) return exceptionPdu(functionCode, result.exceptionCode);
      return Buffer.from([functionCode, address >>> 8, address & 0xff, quantity >>> 8, quantity & 0xff]);
    }
    return exceptionPdu(functionCode, EXCEPTIONS.ILLEGAL_FUNCTION);
  }
}

module.exports = {ModbusTcpServer, exceptionPdu};
