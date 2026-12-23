'use strict';
const assert=require('node:assert/strict');
const g=require('../src/geometry.js');
const d=g.dimensions(43.5,70);
assert.deepEqual(d,{radius:43.5,hubHeight:70,diameter:87,top:113.5,bottom:26.5});
assert.throws(()=>g.dimensions(43.5,40));
for(const h of [70,80,100]){
  const svg=g.draw(43.5,h);
  const [,y,r]=svg.match(/id="cc-sweep" cx="[^"]+" cy="([^"]+)" r="([^"]+)"/);
  const px=(380-Number(y))/h;
  assert.ok(Math.abs(2*Number(r)/px-87)<.001);
  assert.match(svg,/id="cc-diameter" data-m="87"/);
  assert.match(svg,new RegExp('id="cc-hub-height" data-m="'+h+'"'));
  assert.equal((svg.match(/rotate\((0|120|240)\)/g)||[]).length,3);
}
console.log('OK: 87 m sweep and editable hub height share the same scale');
