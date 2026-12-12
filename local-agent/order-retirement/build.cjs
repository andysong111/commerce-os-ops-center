'use strict';
const fs=require('node:fs'),path=require('node:path'),ts=require('typescript');
const src=path.resolve(__dirname,'../../src/lib'),dest=process.argv[2];
if(!dest) throw Error('로컬 실행기 설치 디렉터리를 지정하세요.');
const done=new Set();
function compile(relative) {
  const file=path.resolve(src,relative+'.ts');
  if(!file.startsWith(src+path.sep))throw Error('Unexpected module');
  if(done.has(file))return;
  done.add(file);
  const out=path.join(dest,'compiled',relative+'.js');
  let js=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
  js=js.replace(/require\("([^"]+)"\)/g,(all,name)=>{
    if(!name.startsWith('.') && !name.startsWith('@/lib/'))return all;
    const dep=name.startsWith('@/lib/')?name.slice(6):path.relative(src,path.resolve(path.dirname(file),name));
    compile(dep);
    const rel=path.relative(path.dirname(out),path.join(dest,'compiled',dep+'.js')).replaceAll(path.sep,'/');
    return 'require('+JSON.stringify(rel.startsWith('.')?rel:'./'+rel)+')';
  });
  fs.mkdirSync(path.dirname(out),{recursive:true});fs.writeFileSync(out,js);
}
for(const name of ['shopling/shoplingReadClient','receiptUniverseMarkets','receiptUniverseMallCatalog'])compile(name);
for(const name of ['review.cjs','price-evidence.cjs','collection-event.cjs','executor.cjs','sources.cjs','server.cjs'])fs.copyFileSync(path.join(__dirname,name),path.join(dest,name));
