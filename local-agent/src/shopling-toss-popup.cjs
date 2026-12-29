"use strict";

// Runs in the specific prodMallOpt popup. Reading and assembling a draft are
// intentionally separate from saving. No network, submit or parent controls.
function mallPopup({goodsKey, standard, mall, draft, skus, review=false}) {
  const check = (ok, key) => { if (!ok) throw Error(key); };
  const all = (selector, root=document) => [...root.querySelectorAll(selector)];
  function one(list) { check(list.length===1,"ambiguous_control");return list[0]; }
  const url=new URL(location.href);
  const select=one(all("select#small_cd"));
  const cp=mall==="SMALL_00012";
  const form=one(all('form[name="frm_sv"]'));
  const input=(name,root=form)=>one(all('input[name="'+name+'"]',root)).value;
  check(url.origin==="https://admin1.shopling.co.kr" && url.pathname==="/prod/prodMallOpt.phtml" &&
    url.searchParams.get("prod_id")===goodsKey && url.searchParams.get("s_cate_cd")===standard &&
    (cp || (mall==="SMALL_00194" && url.searchParams.get("small_cd")===mall)) &&
    input("prod_id")===goodsKey && input("s_cate_cd")===standard && input("small_cd")===mall &&
    select.value===mall && select.selectedOptions[0]?.text.trim()===(cp?"쿠팡":"토스쇼핑") &&
    window.cp_small_cd===mall && typeof window.cp_has_saved==="boolean" && window.cp_saved_err==="" &&
    window.cp_max_axes===3 && input("sv_clear")==="" && !window.cp_sv_wait,"mall_binding");
  const category=select.closest("tr").nextElementSibling.innerText.match(/\((\d+)\)\s*$/)?.[1];
  check(category,"mall_category");
  const rows=()=>all("#cp_list_body tr");
  const saved=window.cp_has_saved;
  check(saved || rows().length===0 || (review && !cp && !draft),"unknown_existing");
  const fields=[], controls=new Map(), existing=[];
  for(const row of all('#cp_tbl tr[id^="cp_tr"]')){
    const i=row.id.slice(5);
    const name=one(all("#cp_name"+i,row)).value.trim();
    const value=one(all("#cp_value"+i,row));
    const label=row.cells[0].innerText.replace(/\s/g,"");
    const unit=row.querySelector("#cp_unit"+i)?.value||"";
    if(label.startsWith("[기존]")){existing.push({name,value});continue;}
    const kind=label.startsWith("[필수]")?"required":label.startsWith("[선택필수]")?"one":
      label.startsWith("[비필수]")?"optional":"";
    const group=kind==="one"?name.match(/^\(택(\d+)\)/)?.[1]:"";
    const key=group?name.replace(/^\(택\d+\)\s*/,""):name;
    check(kind && key && (kind!=="one" || group) && !controls.has(key),"category_schema");
    fields.push({name:key,kind,...(unit?{unit}:{}),...(group?{group}:{})});
    controls.set(key,{value,unit});
  }
  const read=()=>{
    if(!rows().length)return {mall,category,saved,complete:!saved,links:[],fields:[]};
    const names=input("sv_title").split(",").map(s=>s.trim());
    const selected=names.map(name=>{
      const field=controls.get(name);
      check(field?.value.value,"unknown_axis");
      const unit=field.unit;
      const values=field.value.value.split(",").map(raw=>{
        const v=raw.trim();
        // The saved editor returns "1개", while the unsaved input contains "1".
        const number=saved && unit && v.endsWith(unit)?v.slice(0,-unit.length):v;
        check(!unit || /^[1-9]\d*$/.test(number),"invalid_unit");
        return number;
      });
      return {name,unit,values};
    });
    const links=rows().map(row=>{
      const values=input("sv_value[]",row).split(",").map(s=>s.trim());
      check(values.length===selected.length,"broken_values");
      const link={code:input("sv_opt_id[]",row),values:{}};
      selected.forEach(({name,unit,values:allowed},i)=>{
        const exact=allowed.filter(v=>v+unit===values[i]);
        check(exact.length===1,"unit_mismatch");
        link.values[name]=exact[0];
      });
      return link;
    });
    return {mall,category,saved,complete:links.every(l=>/^[1-9]\d*$/.test(l.code)) &&
      !/미연결|연결끊김/.test(one(all("#cp_list_body")).innerText),links,fields:selected};
  };
  if(!draft)return {fields,options:read()};
  check(!cp && !saved && draft.category===category && draft.mall===mall &&
    draft.fields.length>=1 && draft.fields.length<=3 && draft.links.length===skus.length &&
    skus.length>0 && existing.length<=1 && [...controls.values()].every(c=>!c.value.value),"draft_scope");
  for(const e of existing){
    const parts=e.value.value.split(",").map(s=>s.trim());
    check(skus.every(s=>s.title===e.name && parts.includes(s.detail)) && parts.length===skus.length,"source_changed");
    e.value.value="";
  }
  for(const f of draft.fields){
    const c=controls.get(f.name);
    check(c && c.unit===f.unit && !c.value.readOnly && !c.value.disabled,"invalid_control");
    c.value.value=f.values.join(",");
  }
  const combine=one(all('input[type=button][onclick*="cp_opt_convert"]').filter(e=>e.value.startsWith("옵션조합하기")));
  combine.click();
  const match=link=>one(draft.links.filter(l=>Object.keys(link.values).length===Object.keys(l.values).length &&
    Object.entries(l.values).every(([k,v])=>link.values[k]===v)));
  const initial=read();
  check(initial.links.length===skus.length && new Set(initial.links.map(l=>match(l).code)).size===skus.length,"unexpected_combinations");
  let connected=0;
  for(const want of draft.links){
    const current=read();
    const index=current.links.findIndex(l=>match(l).code===want.code);
    const link=current.links[index];
    check(link && (link.code==="0" || link.code===want.code),"wrong_auto_link");
    if(link.code===want.code)continue;
    const source=one(skus.filter(s=>s.code===want.code));
    const button=(r,value)=>one(all('input[type=button]',r).filter(e=>e.value.trim()===value&&!e.disabled));
    button(rows()[index],"설정").click();
    const target=one(all("#cp_link_layer tr").filter(r=>{
      const cells=[...r.cells].map(c=>c.textContent.trim());
      return cells[0]===source.code && cells[4]===source.title && cells[5]===source.detail;
    }));
    button(target,"선택").click();
    check(read().links.some(l=>l.code===want.code && match(l).code===want.code),"selection_failed");
    connected++;
  }
  const final=read();
  check(final.complete && final.links.length===skus.length && final.links.every(l=>l.code===match(l).code) &&
    new Set(final.links.map(l=>l.code)).size===skus.length && !window.cp_has_saved,"final_binding");
  return {options:final,connected};
}
module.exports={mallPopup};
