import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import inventory from "./inventory";
import { signBizSuitToken, type BizSuitTokenClaims } from "../lib/jwt";
const SECRET="inventory-route-test-secret-at-least-32-characters";
const TENANT_ID="11111111-1111-4111-8111-111111111111";
const claims:BizSuitTokenClaims={sub:"global-user-1",tenant_id:TENANT_ID,role:"owner",staff_id:"staff-1",sid:"session-1",sv:1,iat:Math.floor(Date.now()/1000)-5,exp:Math.floor(Date.now()/1000)+3600,type:"access",jti:"inventory-test-token"};
const sessionRow={session_id:"session-1",user_id:"global-user-1",tenant_id:TENANT_ID,staff_id:"staff-1",session_kind:"business",revoked_at:null,global_user_active:1,tenant_status:"active",session_version:1,membership_role:"owner",membership_active:1};
function makeApp(role="owner"){
 const calls:Array<{sql:string;values:unknown[]}>=[];
 const DB={prepare(sql:string){return{bind(...values:unknown[]){calls.push({sql,values});return{
 async first<T>(){if(sql.includes("FROM user_sessions s"))return{...sessionRow,membership_role:role} as T;if(sql.includes("FROM locations WHERE tenant_id"))return{id:"22222222-2222-4222-8222-222222222222"} as T;if(sql.includes("FROM products WHERE id=? AND tenant_id=?"))return{id:"33333333-3333-4333-8333-333333333333"} as T;return null;},
 async all<T>(){return{success:true,results:[] as T[]};},async run(){return{success:true,meta:{changes:1}};}
 };}}},async batch(statements:unknown[]){return statements.map(()=>({success:true,meta:{changes:1}}));}} as unknown as D1Database;
 const app=new Hono();app.route("/api/v1",inventory);return{app,env:{DB,JWT_SECRET:SECRET} as never,calls};
}
async function headers(role="owner"){const token=await signBizSuitToken({...claims,role},SECRET);return{Authorization:`Bearer ${token}`,"Content-Type":"application/json"};}
describe("legacy inventory compatibility routes",()=>{
 it("returns the stock rows expected by the mobile inventory screen",async()=>{
  const{app,env}=makeApp();
  const response=await app.request("/api/v1/inventory",{headers:await headers()},env);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual([]);
 });
 it("rejects invalid stock adjustment payloads before writing",async()=>{const{app,env,calls}=makeApp();const response=await app.request("/api/v1/inventory/adjust",{method:"POST",headers:await headers(),body:JSON.stringify({product_id:"not-a-uuid",quantity:0,reason:"restock"})},env);expect(response.status).toBe(400);expect(calls.some(x=>x.sql.includes("INSERT INTO inventory_logs"))).toBe(false);});
 it("requires inventory management permission for stock receiving",async()=>{const{app,env}=makeApp("cashier");const response=await app.request("/api/v1/inventory/receive",{method:"POST",headers:await headers("cashier"),body:JSON.stringify({product_id:"33333333-3333-4333-8333-333333333333",quantity:4})},env);expect(response.status).toBe(403);});
 it("rejects invalid inventory log filters",async()=>{const{app,env}=makeApp();const response=await app.request("/api/v1/inventory/logs?product_id=bad",{headers:await headers()},env);expect(response.status).toBe(400);});
});
