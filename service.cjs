#!/usr/bin/env node
'use strict';
/*
 * Cross-platform service control for WindTwin (Windows / macOS / Linux).
 * Usage:
 *   node service.cjs start|stop|restart|status [server|modbus] [--port N] [-- extra args]
 * Examples:
 *   node service.cjs start
 *   node service.cjs stop
 *   node service.cjs status
 *   node service.cjs start modbus -- --port 1502 --wind-profile step
 *   node service.cjs restart server --port 8878
 */
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const os = require('node:os');
const {spawn} = require('node:child_process');

function lanUrls(port) {
  const list = [];
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const n of entries || []) {
      if (n.family === 'IPv4' && !n.internal) list.push(`http://${n.address}:${port}/`);
    }
  }
  return [...new Set(list)];
}

const root = __dirname;
const stateDir = path.join(root, '.run');
const services = {
  server: {script: 'server.cjs', host: '127.0.0.1', port: 8877, label: '在线服务'},
  web: {script: 'server.cjs', host: '127.0.0.1', port: 8877, label: '在线服务', alias: 'server'},
  modbus: {script: 'modbus-server.cjs', host: '127.0.0.1', port: 1502, label: 'Modbus 台架'},
};
const canonical = name => {
  if (!name) return 'server';
  if (name in services) return services[name].alias || name;
  return null;
};
const metaPath = name => path.join(stateDir, `${name}.json`);
const logPath = name => path.join(stateDir, `${name}.log`);

function parseArgs(argv) {
  const args = argv.slice();
  let extra = [];
  const dash = args.indexOf('--');
  if (dash >= 0) {
    extra = args.slice(dash + 1);
    args.length = dash;
  }
  let port = null;
  const i = args.indexOf('--port');
  if (i >= 0) {
    port = Number(args[i + 1]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('--port 需为 1～65535 的整数');
    args.splice(i, 2);
  }
  const command = args[0];
  const nameArg = args[1];
  return {command, nameArg, port, extra};
}

function alive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

function readMeta(name) {
  try {
    const m = JSON.parse(fs.readFileSync(metaPath(name), 'utf8'));
    return m && Number.isInteger(m.pid) ? m : null;
  } catch {
    return null;
  }
}

function removeMeta(name) {
  try { fs.unlinkSync(metaPath(name)); } catch {}
}

function canConnect(host, port, timeout = 400) {
  return new Promise(resolve => {
    const socket = net.connect({host, port});
    let done = false;
    const finish = ok => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeout);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

function tail(file, lines = 12) {
  try {
    const text = fs.readFileSync(file, 'utf8').trimEnd().split(/\r?\n/);
    return text.slice(-lines).join('\n');
  } catch {
    return '';
  }
}

async function waitForPort(host, port, pid, timeoutMs = 8000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await canConnect(host, port)) return true;
    if (!alive(pid)) return false;
    await sleep(150);
  }
  return await canConnect(host, port);
}

async function start(name, options) {
  const svc = services[name];
  if (!services[name]) throw Error('未知服务 ' + name);
  fs.mkdirSync(stateDir, {recursive: true});
  const existing = readMeta(name);
  if (existing && alive(existing.pid)) {
    console.log(`${svc.label}（${name}）已在运行，PID ${existing.pid}，端口 ${existing.host}:${existing.port}`);
    return;
  }
  if (existing) removeMeta(name);
  const port = options.port ?? svc.port;
  const host = svc.host;
  if (await canConnect(host, port)) {
    throw Error(`端口 ${host}:${port} 已被其他进程占用（不是由 service.cjs 管理的实例）。` +
      `请先停止占用该端口的旧 ${svc.script} 进程（例如任务管理器 / kill / 之前打开终端里的 Ctrl+C），再执行 node service.cjs start。`);
  }
  const args = [path.join(root, svc.script)];
  if (name === 'modbus') {
    args.push('--host', host, '--port', String(port));
    args.push(...options.extra);
  } else {
    args.push(...options.extra);
  }
  const log = logPath(name);
  const fd = fs.openSync(log, 'w');
  const env = {...process.env, ...(name === 'server' ? {WT_PORT: String(port)} : {})};
  const child = spawn(process.execPath, args, {
    cwd: root, env, detached: true, windowsHide: true, stdio: ['ignore', fd, fd],
  });
  fs.closeSync(fd);
  child.unref();
  const meta = {pid: child.pid, name, script: svc.script, host, port, startedAt: new Date().toISOString(), log};
  fs.writeFileSync(metaPath(name), JSON.stringify(meta, null, 2) + '\n');
  const ok = await waitForPort(host, port, child.pid);
  if (!ok) {
    if (alive(child.pid)) {
      try { process.kill(child.pid, 'SIGTERM'); } catch {}
      await sleep(500);
      try { process.kill(child.pid, 'SIGKILL'); } catch {}
    }
    removeMeta(name);
    const out = tail(log);
    throw Error(`${svc.label} 启动失败（端口 ${host}:${port} 未就绪）。\n${out ? '日志：\n' + out : '查看日志：' + log}`);
  }
  console.log(`${svc.label}（${name}）已启动，PID ${child.pid}，地址 ${name === 'modbus' ? 'tcp://' : 'http://'}${host}:${port}${name === 'modbus' ? '' : '/'}，日志 ${log}`);
  if (name === 'server') {
    const lan = lanUrls(port);
    if (lan.length) console.log(`局域网访问：${lan.join('  ')}`);
    console.log(`停止：node service.cjs stop`);
  }
}

async function stop(name) {
  const svc = services[name];
  if (!services[name]) throw Error('未知服务 ' + name);
  const meta = readMeta(name);
  if (!meta || !alive(meta.pid)) {
    if (meta) removeMeta(name);
    console.log(`${svc.label}（${name}）未在运行`);
    return;
  }
  const pid = meta.pid;
  try { process.kill(pid, 'SIGTERM'); } catch {}
  const end = Date.now() + 5000;
  while (Date.now() < end && alive(pid)) await sleep(120);
  if (alive(pid)) {
    try { process.kill(pid, 'SIGKILL'); } catch {}
    const end2 = Date.now() + 2000;
    while (Date.now() < end2 && alive(pid)) await sleep(100);
  }
  if (alive(pid)) throw Error(`${svc.label}（${name}）PID ${pid} 未能停止`);
  removeMeta(name);
  console.log(`${svc.label}（${name}）已停止（PID ${pid}）`);
}

async function status(name) {
  const svc = services[name];
  if (!services[name]) throw Error('未知服务 ' + name);
  const meta = readMeta(name);
  if (!meta || !alive(meta.pid)) {
    if (meta) removeMeta(name);
    const occupied = await canConnect(svc.host, svc.port);
    if (occupied) {
      console.log(`${svc.label}（${name}）：未由 service.cjs 管理，但端口 ${svc.host}:${svc.port} 被其他进程占用（可能是旧版 ${svc.script}，页面不会自动更新）。请先结束该进程，再 node service.cjs start。`);
      return true;
    }
    console.log(`${svc.label}（${name}）：已停止`);
    return false;
  }
  const reachable = await canConnect(meta.host, meta.port);
  const started = Date.parse(meta.startedAt);
  const up = Number.isFinite(started) ? Math.max(0, Math.round((Date.now() - started) / 1000)) : 0;
  console.log(`${svc.label}（${name}）：运行中 · PID ${meta.pid} · ${meta.host}:${meta.port} · ${reachable ? '端口可连接' : '端口未响应'} · 已运行 ${up}s${meta.log ? ' · 日志 ' + meta.log : ''}`);
  if (name === 'server' && reachable) {
    const lan = lanUrls(meta.port);
    if (lan.length) console.log(`局域网访问：${lan.join('  ')}`);
  }
  return reachable;
}

async function main() {
  const {command, nameArg, port, extra} = parseArgs(process.argv.slice(2));
  if (!['start', 'stop', 'restart', 'status'].includes(command)) {
    console.log('用法：node service.cjs <start|stop|restart|status> [server|modbus] [--port N] [-- extra args]');
    console.log('  server（默认）：在线服务 server.cjs，默认监听 0.0.0.0:8877（本机与局域网均可访问）');
    console.log('  modbus：独立 Modbus 台架 modbus-server.cjs，默认 127.0.0.1:1502');
    process.exit(command ? 1 : 0);
  }
  if (command === 'status' && !nameArg) {
    const a = await status('server');
    const b = await status('modbus');
    process.exit(a || b ? 0 : 3);
  }
  const name = canonical(nameArg);
  if (!name) throw Error('未知服务 ' + nameArg + '（可用：server、modbus）');
  if (command === 'start') await start(name, {port, extra});
  else if (command === 'stop') await stop(name);
  else if (command === 'restart') {
    await stop(name);
    await start(name, {port, extra});
  } else await status(name);
}

main().catch(err => {
  console.error('错误：' + (err && err.message ? err.message : err));
  process.exit(1);
});