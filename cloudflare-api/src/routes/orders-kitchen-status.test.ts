import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import orders from "./orders";
import { signBizSuitToken, type BizSuitTokenClaims } from "../lib/jwt";
const SECRET="kitchen-status-test-secret-at-least-32-characters";
const TENANT_ID="11111111-1111-4111-8111-111111111111";
const ORDER_ID="33333333-3333-4333-8333-333333333333";
const ITEM_ID="55555555-5555-4555-8555-555555555555";
const claims:BizSuitTokenClaims={sub:"global-user-1",tenant_id:TENANT_ID,role:"owner",staff_id:"staff-1",sid:"session-1",sv:1,iat:Math.floor(Date.now()/1000)-5,exp:Math.floor(Date.now()/1000)+3600,type:"access",jti:"kitchen-status-test"};
const session={session_id:"session-1",user_id:"global-user-1",tenant_id:TENANT_ID,staff_id:"staff-1",session_kind:"business",revoked_at:null,global_user_active:1,tenant_status:"active",session_version:1,membership_role:"owner",membership_active:1};
function makeApp(role="owner",orderExists=true,itemExists=true){
 const calls:Array<{sql:string;values:unknown[]}>=[];
 const DB={prepare(sql:string){return{bind(...values:unknown[]){calls.push({sql,values});return{
 async first<T>(){if(sql.includes("FROM user_sessions s"))return{...session,membership_role:role} as T;if(sql.includes("SELECT id,status FROM orders"))return(orderExists?{id:ORDER_ID,status:"open"}:null) as T;return null;},
 async all<T>(){if(sql.includes("SELECT id,kot_id,kitchen_status FROM order_items"))return{success:true,results:(itemExists?[{id:ITEM_ID,kot_id:"66666666-6666-4666-8666-666666666666",kitchen_status:"pending"}]:[]) as T[]};if(sql.includes("SELECT kitchen_status FROM order_items"))return{success:true,results:[{kitchen_status:"ready"}] as T[]};if(sql.includes("SELECT * FROM order_items"))return{success:true,results:[] as T[]};return{success:true,results:[] as T[]};},
 async run(){return{success:true,meta:{changes:1}};}
 };}}},async batch(statements:unknown[]){return statements.map(()=>({success:true,meta:{changes:1}}));}} as unknown as D1Database;
 const app=new Hono();app.route("/api/v1",orders);return{app,env:{DB,JWT_SECRET:SECRET} as never,calls};
}
async function headers(role="owner"){const token=await signBizSuitToken({...claims,role},SECRET);return{Authorization:`Bearer ${token}`,"Content-Type":"application/json"};}
describe("order kitchen item status route",()=>{
 it("validates unique item IDs and kitchen status",async()=>{const{app,env,calls}=makeApp();const response=await app.request(`/api/v1/orders/${ORDER_ID}/items/status`,{method:"POST",headers:await headers(),body:JSON.stringify({item_ids:[ITEM_ID,ITEM_ID],status:"ready"})},env);expect(response.status).toBe(400);expect(calls.some(x=>x.sql.startsWith("UPDATE order_items"))).toBe(false);});
 it("requires kitchen.update permission",async()=>{const{app,env}=makeApp("cashier");const response=await app.request(`/api/v1/orders/${ORDER_ID}/items/status`,{method:"POST",headers:await headers("cashier"),body:JSON.stringify({item_ids:[ITEM_ID],status:"ready"})},env);expect(response.status).toBe(403);});
 it("returns not found for an item outside the order",async()=>{const{app,env}=makeApp("owner",true,false);const response=await app.request(`/api/v1/orders/${ORDER_ID}/items/status`,{method:"POST",headers:await headers(),body:JSON.stringify({item_ids:[ITEM_ID],status:"ready"})},env);expect(response.status).toBe(404);});
});
