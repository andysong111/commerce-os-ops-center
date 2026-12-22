import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { join } from "node:path";

test("market receipts commit once under the same claim and never rewrite a previous upload", async () => {
  const {PGlite} = await import(pathToFileURL(join(process.env.PGLITE_DIR || ".", "node_modules/@electric-sql/pglite/dist/index.js")).href);
  const sql = name => readFileSync(new URL("../supabase/migrations/"+name+".sql",import.meta.url),"utf8");
  const base = sql("202608300001_shopling_market_pipeline_idempotency_v05");
  const migration = sql("20261222070303_market_registration_review");
  const db = new PGlite();
  try {
    await db.exec("create role anon;create role authenticated;create role service_role;");
    await db.exec(base.slice(0,base.indexOf("-- v0.4.0")));
    await db.exec(base.slice(base.indexOf("create or replace function public.report_shopling_market_pipeline_task"),base.indexOf("revoke all on function public.claim_shopling")));
    const owner=randomUUID();
    const seed = async (key,group,partner,state) => db.query("insert into shopling_market_pipeline_ledger (owner_id,goods_key,launch_item_id,profile,product_group_key,ptn_goods_cd,status,claim_run_id,market_status,submit_armed_at) values ($1,$2,'test','sample',$3,$4,$5,'batch','submit_armed',now())",[owner,key,group,partner,state]);
    await seed("909090","wholesale1","DM1_A","sent");
    await db.exec(migration);
    await db.exec(migration);
    await seed("888888","wholesale1","DM1_B","claimed");
    const task={goodsKey:"888888",partner:"DM1_B",group:"wholesale1",mall:"SMALL_00177",state:"category_pending",marketProduct:"CH8888",linkId:"12345"};
    const report = async (review,run="batch",id=owner) => (await db.query("select record_shopling_registration_review($1,$2,$3,$4,$5,'sent','original','ok',$6) as ok",
      [id,run,task.goodsKey,task.group,task.partner,JSON.stringify(review)])).rows[0].ok;
    assert.equal(await report(task,"other"),false);
    assert.equal(await report(task,"batch",randomUUID()),false);
    for(const patch of [{mall:"SMALL_00019"},{partner:"DM1_X"},{state:"verified"},{goodsKey:"909090"},{state:"link_check"}])
      assert.equal(await report({...task,...patch}),false);
    assert.equal(await report(task),true);
    assert.equal(await report(task),false);
    const rows = (await db.query("select status,registration_review from shopling_market_pipeline_ledger order by goods_key")).rows;
    assert.deepEqual(rows,[{status:"sent",registration_review:task},{status:"sent",registration_review:null}]);
  } finally { await db.close(); }
});
