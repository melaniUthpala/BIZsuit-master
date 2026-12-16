import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import orders from "./orders";
import { signBizSuitToken, type BizSuitTokenClaims } from "../lib/jwt";
const SECRET="order-item-move-test-secret-at-least-32-characters";
const TENANT_ID="11111111-1111-4111-8111-111111111111";
const SOURCE_ID="33333333-3333-4333-8333-333333333333";
const TARGET_ID="44444444-4444-4444-8444-444444444444";
const ITEM_ID="55555555-5555-4555-8555-555555555555";
const claims:BizSuitTokenClaims={sub:"global-user-1",tenant_id:TENANT_ID,role:"owner",staff_id:"staff-1",sid:"session-1",sv:1,iat:Math.floor(Date.now()/1000)-5,exp:Math.floor(Date.now()/1000)+3600,type:"access",jti:"order-item-move-test"};
const session={session_id:"session-1",user_id:"global-user-1",tenant_id:TENANT_ID,staff_id:"staff-1",session_kind:"business",revoked_at:null,global_user_active:1,tenant_status:"active",session_version:1,membership_role:"owner",membership_active:1};
function makeApp(targetExists=true,paymentExists=false){
 const calls:Array<{sql:string;values:unknown[]}>=[];
 const DB={prepare(sql:string){return{bind(...values:unknown[]){calls.push({sql,values});return{
 async first<T>(){if(sql.includes("FROM user_sessions s"))return session as T;if(sql.includes("SELECT * FROM orders WHERE id=?")){const id=String(values[0]);if(id===SOURCE_ID)return{id:SOURCE_ID,status:"open",discount_amount:0,offer_id:null,table_id:null,code:"A1"} as T;if(id===TARGET_ID&&targetExists)return{id:TARGET_ID,status:"open",discount_amount:0,offer_id:null,table_id:null,code:"A2"} as T;}if(sql.includes("SELECT order_id FROM payments"))return(paymentExists?{order_id:SOURCE_ID}:null) as T;if(sql.includes("SELECT * FROM order_items"))return{id:ITEM_ID,quantity:2,subtotal:200,tax_amount:0,unit_price:100,kitchen_status:"pending",notes:null,comp_reason:null,product_id:"66666666-6666-4666-8666-666666666666",variant_id:null,kot_id:null,name:"Tea",variant_name:null,tax_rate:0,tax_components:null,hsn_sac:null,status_at:null,created_at:"2026-12-16"} as T;if(sql.includes("AS subtotal"))return{subtotal:100,tax:0} as T;if(sql.includes("SELECT COUNT(*) count"))return{count:1} as T;return null;},
 async all<T>(){if(sql.includes("FROM payments"))return{success:true,results:(paymentExists?[{order_id:SOURCE_ID}]:[]) as T[]};return{success:true,results:[] as T[]};},
 async run(){return{success:true,meta:{changes:1}};}
 };}}},async batch(statements:unknown[]){return statements.map(()=>({success:true,meta:{changes:1}}));}} as unknown as D1Database;
 const app=new Hono();app.route("/api/v1",orders);return{app,env:{DB,JWT_SECRET:SECRET} as never,calls};
}
async function headers(){const token=await signBizSuitToken(claims,SECRET);return{Authorization:`Bearer ${token}`,"Content-Type":"application/json"};}
describe("order item move route",()=>{
 it("rejects self-targeting and malformed requests",async()=>{const{app,env,calls}=makeApp();const response=await app.request(`/api/v1/orders/${SOURCE_ID}/items/move`,{method:"POST",headers:await headers(),body:JSON.stringify({target_order_id:SOURCE_ID,items:[{item_id:ITEM_ID}]})},env);expect(response.status).toBe(400);expect(calls.some(x=>x.sql.includes("FROM orders WHERE id=?"))).toBe(false);});
 it("rejects a target bill outside the tenant",async()=>{const{app,env}=makeApp(false);const response=await app.request(`/api/v1/orders/${SOURCE_ID}/items/move`,{method:"POST",headers:await headers(),body:JSON.stringify({target_order_id:TARGET_ID,items:[{item_id:ITEM_ID}]})},env);expect(response.status).toBe(404);});
 it("prevents moving items after a payment",async()=>{const{app,env}=makeApp(true,true);const response=await app.request(`/api/v1/orders/${SOURCE_ID}/items/move`,{method:"POST",headers:await headers(),body:JSON.stringify({target_order_id:TARGET_ID,items:[{item_id:ITEM_ID}]})},env);expect(response.status).toBe(409);});
});
