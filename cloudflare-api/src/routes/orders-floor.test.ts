import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import orders from "./orders";
import { signBizSuitToken, type BizSuitTokenClaims } from "../lib/jwt";
const SECRET="table-transfer-test-secret-at-least-32-characters";
const TENANT_ID="11111111-1111-4111-8111-111111111111";
const ORDER_ID="33333333-3333-4333-8333-333333333333";
const TABLE_ID="44444444-4444-4444-8444-444444444444";
const claims:BizSuitTokenClaims={sub:"global-user-1",tenant_id:TENANT_ID,role:"owner",staff_id:"staff-1",sid:"session-1",sv:1,iat:Math.floor(Date.now()/1000)-5,exp:Math.floor(Date.now()/1000)+3600,type:"access",jti:"table-transfer-test"};
const session={session_id:"session-1",user_id:"global-user-1",tenant_id:TENANT_ID,staff_id:"staff-1",session_kind:"business",revoked_at:null,global_user_active:1,tenant_status:"active",session_version:1,membership_role:"owner",membership_active:1};
function makeApp(role="owner",orderExists=true,tableExists=true){
 const calls:Array<{sql:string;values:unknown[]}>=[];
 const DB={prepare(sql:string){return{bind(...values:unknown[]){calls.push({sql,values});return{
 async first<T>(){if(sql.includes("FROM user_sessions s"))return{...session,membership_role:role} as T;if(sql.includes("SELECT id,table_id,status FROM orders"))return(orderExists?{id:ORDER_ID,table_id:null,status:"open"}:null) as T;if(sql.includes("FROM tables WHERE id=?"))return(tableExists?{id:TABLE_ID,table_number:"T2",assigned_staff_id:null}:null) as T;return null;},
 async all<T>(){return{success:true,results:[] as T[]};},async run(){return{success:true,meta:{changes:1}};}
 };}}},async batch(statements:unknown[]){return statements.map(()=>({success:true,meta:{changes:1}}));}} as unknown as D1Database;
 const app=new Hono();app.route("/api/v1",orders);return{app,env:{DB,JWT_SECRET:SECRET} as never,calls};
}
async function headers(role="owner"){const token=await signBizSuitToken({...claims,role},SECRET);return{Authorization:`Bearer ${token}`,"Content-Type":"application/json"};}
describe("table transfer and bill merge routes",()=>{
 it("validates target table IDs before reading the order",async()=>{const{app,env,calls}=makeApp();const response=await app.request(`/api/v1/orders/${ORDER_ID}/transfer`,{method:"POST",headers:await headers(),body:JSON.stringify({table_id:"bad"})},env);expect(response.status).toBe(400);expect(calls.some(x=>x.sql.includes("FROM orders WHERE id=? AND tenant_id=?"))).toBe(false);});
 it("requires table transfer permission",async()=>{const{app,env}=makeApp("cashier");const response=await app.request(`/api/v1/orders/${ORDER_ID}/transfer`,{method:"POST",headers:await headers("cashier"),body:JSON.stringify({table_id:TABLE_ID})},env);expect(response.status).toBe(403);});
 it("returns not found for a target table outside the tenant",async()=>{const{app,env}=makeApp("owner",true,false);const response=await app.request(`/api/v1/orders/${ORDER_ID}/transfer`,{method:"POST",headers:await headers(),body:JSON.stringify({table_id:TABLE_ID})},env);expect(response.status).toBe(404);});
 it("rejects merging a bill into itself",async()=>{const{app,env,calls}=makeApp();const response=await app.request(`/api/v1/orders/${ORDER_ID}/merge`,{method:"POST",headers:await headers(),body:JSON.stringify({source_order_id:ORDER_ID})},env);expect(response.status).toBe(400);expect(calls.some(x=>x.sql.includes("SELECT * FROM orders"))).toBe(false);});
});
