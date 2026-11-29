import {mkdir,cp} from 'node:fs/promises';
import path from 'node:path';
const source='node_modules/pdfjs-dist', target='public/vendor/pdfjs';
await mkdir(target,{recursive:true});
for(const file of ['pdf.mjs','pdf.worker.mjs'])await cp(path.join(source,'legacy/build',file),path.join(target,file));
for(const file of ['cmaps','standard_fonts','wasm','LICENSE'])await cp(path.join(source,file),path.join(target,file),{recursive:true});
console.log('Native Reader: same-origin PDF.js renderer, worker, fonts and maps installed.');
