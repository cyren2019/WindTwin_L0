'use strict';
const fs=require('node:fs'),path=require('node:path');
const read=f=>fs.readFileSync(path.join(__dirname,'src',f),'utf8');
const sources=['ccwe87df-data.cjs','model-format.cjs','ccwe87df.cjs','engine.cjs','session.cjs'];
const html=read('workspace.html').replace('/* ENGINE */',()=>sources.map(read).join('\n')).replace('/* VIEW */',()=>['geometry.js','fmi-packages.js','fmi-ui.js','view.js'].map(read).join('\n'));
fs.writeFileSync(path.join(__dirname,'WindTwin_L0.html'),html);
