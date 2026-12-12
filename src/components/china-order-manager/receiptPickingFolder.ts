type Directory = {
  values():AsyncIterable<{kind:string;name:string;getFile():Promise<File>}>;
  queryPermission(options:{mode:"read"}):Promise<PermissionState>;
  requestPermission(options:{mode:"read"}):Promise<PermissionState>;
};
async function folderStore<T>(mode:IDBTransactionMode,use:(store:IDBObjectStore)=>IDBRequest<T>) {
  const db=await new Promise<IDBDatabase>((resolve,reject)=>{
    const req=indexedDB.open("commerce-receipt-picking-folders",1);
    req.onupgradeneeded=()=>req.result.createObjectStore("folders");
    req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
  });
  try{
    return await new Promise<T>((resolve,reject)=>{
      const tx=db.transaction("folders",mode), req=use(tx.objectStore("folders"));
      tx.oncomplete=()=>resolve(req.result);tx.onabort=()=>reject(tx.error);
    });
  }finally{db.close();}
}
export async function choosePickingFolder(){
  const picker=(window as Window & {showDirectoryPicker?:(o:{id:string;mode:"read"})=>Promise<Directory>}).showDirectoryPicker;
  if(!picker) throw Error("이 브라우저에서는 아래 피킹표 파일을 선택하세요.");
  const handle=await picker.call(window,{id:"commerce-receipt-picking",mode:"read"});
  await folderStore("readwrite",s=>s.put(handle,"snapshots"));
}
export async function recentPickingFiles(){
  const folder=await folderStore<Directory|undefined>("readonly",s=>s.get("snapshots"));
  if(!folder) return [];
  if(await folder.queryPermission({mode:"read"})!=="granted" && await folder.requestPermission({mode:"read"})!=="granted") {
    throw Error("저장된 피킹 폴더의 읽기 권한을 다시 허용하세요.");
  }
  const day=(ms:number)=>new Date(ms+9*3600000).toISOString().slice(0,10).replaceAll("-","");
  const now=Date.now(), start=day(now-29*86400000), end=day(now);
  const files:File[]=[];
  for await(const entry of folder.values()){
    const match=/^(\d{8})-[a-f\d-]{36}\.json$/i.exec(entry.name);
    if(entry.kind==="file" && match && match[1]>=start && match[1]<=end) files.push(await entry.getFile());
  }
  return files;
}
