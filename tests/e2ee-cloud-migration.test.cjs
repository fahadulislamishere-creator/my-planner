const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const vm=require("node:vm");
const sandbox={Object,Array,JSON,Error,Number,Promise}; sandbox.window=sandbox;
for(const f of ["e2ee-migration.js","e2ee-cloud-migration.js"]) vm.runInNewContext(fs.readFileSync(f,"utf8"),sandbox);
function fixture(overrides={}) {
 const state={tasks:[{id:"t1",title:"Private legacy task"}]};
 const row={user_id:"user-a",data:structuredClone(state),updated_at:"v1"};
 const calls=[];
 const crypto={
  encryptPlannerState:async(_k,id,value)=>({format:"ciphertext",accountId:id,payload:structuredClone(value)}),
  decryptPlannerState:async(_k,id,e)=>{if(!e||e.format!=="ciphertext"||e.accountId!==id)throw Error("invalid envelope");return structuredClone(e.payload);}
 };
 const deps={
  crypto,getKey:async()=>({type:"secret"}),
  preserveBackup:async(_id,backupId,raw)=>({saved:typeof raw==="string",backupId}),
  readCloud:async()=>{calls.push("read");return structuredClone(row);},
  writeEncryptedCAS:async(id,expected,envelope)=>{calls.push("write");if(id!==row.user_id||expected!==row.updated_at)return{saved:false};row.data=structuredClone(envelope);row.updated_at="v2";return{saved:true,updatedAt:"v2"};},
  restoreLegacyCAS:async(id,expected,old)=>{calls.push("rollback");if(id!==row.user_id||expected!==row.updated_at)return{saved:false};Object.assign(row,structuredClone(old));return{saved:true};},
  ...overrides
 };
 return {flow:sandbox.MyPlannerE2EECloudMigration.createCloudMigration(deps),row,state,calls,backup:{format:"my-planner-backup",version:1,data:structuredClone(state)}};
}
test("prepare is read-only and binds account, cloud version and exact local backup",async()=>{
 const f=fixture(),r=await f.flow.prepare("user-a",f.state,f.backup,"exact-local-bytes","backup-a");
 assert.equal(r.ready,true);assert.equal(r.expectedCloudVersion,"v1");assert.equal(r.cloudWritesPerformed,false);assert.equal(r.durableBackupConfirmed,true);assert.equal(f.row.updated_at,"v1");
});
test("refuses cross-account and mismatched snapshots before writes",async()=>{
 const f=fixture();await assert.rejects(()=>f.flow.prepare("user-b",f.state,f.backup,"raw","b"),/missing or invalid/);
 const g=fixture();await assert.rejects(()=>g.flow.prepare("user-a",{tasks:[]},g.backup,"raw","b"),/does not match/);
 assert.equal(g.row.updated_at,"v1");
});
test("commit requires confirmation, performs CAS and verifies encrypted read-back",async()=>{
 const f=fixture();await f.flow.prepare("user-a",f.state,f.backup,"raw-local","backup-a");
 await assert.rejects(()=>f.flow.commit("user-a",false),/confirmation/);
 const r=await f.flow.commit("user-a",true);assert.equal(r.verified,true);assert.equal(r.cloudVersion,"v2");assert.equal(f.row.data.format,"ciphertext");
});
test("read-back corruption triggers compare-and-swap rollback",async()=>{
 let f,reads=0;
 f=fixture({readCloud:async()=>{reads++;if(reads===1)return structuredClone(f.row);const bad=structuredClone(f.row);bad.data={format:"tampered"};return bad;}});
 await f.flow.prepare("user-a",f.state,f.backup,"raw","backup-r");
 await assert.rejects(()=>f.flow.commit("user-a",true),/invalid envelope.*rollback restored/);
 assert.equal(f.calls.includes("rollback"),true);assert.equal(f.row.updated_at,"v1");
});
test("rollback refuses to overwrite a newer cloud writer",async()=>{
 let f,reads=0;
 f=fixture({readCloud:async()=>{reads++;if(reads===1)return structuredClone(f.row);f.row.updated_at="v3";const newer=structuredClone(f.row);return newer;}});
 await f.flow.prepare("user-a",f.state,f.backup,"raw","backup-new");
 await assert.rejects(()=>f.flow.commit("user-a",true),/Rollback refused/);
 assert.equal(f.row.updated_at,"v3");
});
