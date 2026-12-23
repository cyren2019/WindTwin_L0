'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const WT = require('../src/engine.cjs');

const defaults = WT.controlDefaults();
assert.deepEqual(defaults, {source:'builtin',modbus:{host:'127.0.0.1',port:1502,unitId:1,staleMs:1000}});
const model = WT.defaults('CCWE87DF');
assert.deepEqual(model.control, defaults);
const missing = structuredClone(model);
delete missing.control;
assert.deepEqual(WT.validate(missing).control, defaults);
assert.deepEqual(WT.validate({version:1,type:'DF',p:{R:60}}).control, defaults);

const external = WT.withControl(model, {source:'modbus',modbus:{host:'0.0.0.0',port:502,unitId:12,staleMs:250}});
assert.deepEqual(external.control, {source:'modbus',modbus:{host:'0.0.0.0',port:502,unitId:12,staleMs:250}});
assert.deepEqual(external.components, model.components);
const part = WT.exportPart(external, 'ctrl');
assert.equal(Object.hasOwn(part, 'control'), false);
assert.equal(Object.hasOwn(WT.replacePart(model, part), 'control'), true);

for (const control of [
  {source:'plc',modbus:defaults.modbus},
  {source:'modbus',modbus:{...defaults.modbus,host:'300.1.1.1'}},
  {source:'modbus',modbus:{...defaults.modbus,host:'127.0.0.01'}},
  {source:'modbus',modbus:{...defaults.modbus,port:0}},
  {source:'modbus',modbus:{...defaults.modbus,unitId:0}},
  {source:'modbus',modbus:{...defaults.modbus,staleMs:49}},
  {source:'modbus',modbus:{...defaults.modbus,staleMs:1000.5}},
  {source:'modbus',modbus:{...defaults.modbus,extra:true}},
]) {
  assert.throws(() => WT.withControl(model, control));
}

const live = structuredClone(model);
live.wind = {...live.wind,mode:'live'};
assert.throws(() => WT.withControl(live, external.control), /外部 Modbus/);
const commands = structuredClone(model);
commands.wind = {...commands.wind,mode:'csv',rows:[[0,9,0,0,0,5000],[1,10,1,1,1,5000]]};
assert.throws(() => WT.withControl(commands, external.control), /外部 Modbus/);
const windOnly = structuredClone(model);
windOnly.wind = {...windOnly.wind,mode:'csv',rows:[[0,9],[1,10]]};
assert.equal(WT.withControl(windOnly, external.control).control.source, 'modbus');

const schema = JSON.parse(fs.readFileSync(path.join(__dirname,'../schemas/windtwin-model-v2.schema.json'),'utf8'));
const plant = schema.oneOf.find(x => x.properties?.kind?.const === 'turbine');
assert.equal(plant.required.includes('control'), false);
assert.deepEqual(plant.properties.control.required, ['source','modbus']);
assert.deepEqual(plant.properties.control.properties.source.enum, ['builtin','modbus']);
assert.deepEqual(plant.properties.control.properties.modbus.properties.port, {type:'integer',minimum:1,maximum:65535});
const bundle = fs.readFileSync(path.join(__dirname,'../WindTwin_L0.html'),'utf8');
for (const marker of ['控制器来源','data-ctrl-source="builtin"','data-ctrl-source="modbus"','id="mb_host"',
  'id="mb_port"','id="mb_unit"','id="mb_stale"','外部 Modbus 需要本机后台','应用并重置','withControl']) {
  assert.ok(bundle.includes(marker), '页面包缺少主控配置界面：' + marker);
}

console.log(JSON.stringify({
  result:'pass',
  checks:['default control','legacy migration','normalized external settings','component isolation',
    'invalid fields','dedicated input conflict','two-column wind CSV','schema parity','built page controls'],
}, null, 2));
