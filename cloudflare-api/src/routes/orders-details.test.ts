import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import orders from "./orders";
import { signBizSuitToken, type BizSuitTokenClaims } from "../lib/jwt";

const SECRET="order-detail-test-secret-at-least-32-characters";
const TENANT_ID="11111111-1111-4111-8111-111111111111";
const ORDER_ID="33333333-3333-4333-8333-333333333333";
const CUSTOMER_ID="44444444-4444-4444-8444-444444444444";
const claims:BizSuitTokenClaims={sub:"global-user-1",tenant_id:TENANT_ID,role:"owner",staff_id:"staff-1",sid:"session-1",sv:1,iat:Math.floor(Date.now()/1000)-5,exp:Math.floor(Date.now()/1000)+3600,type:"access",jti:"order-detail-test"};
const session={session_id:"session-1",user_id:"global-user-1",tenant_id:TENANT_ID,staff_id:"staff-1",session_kind:"business",revoked_at:null,global_user_active:1,tenant_status:"active",session_version:1,membership_role:"owner",membership_active:1};
function makeApp(role="owner",closed=false,customerExists=true){
 const calls:Array<{sql:string;values:unknown[]}>=[];
 const DB={prepare(sql:string){return{bind(...values:unknown[]){calls.push({sql,values});return{
 async first<T>(){if(sql.includes("FROM user_sessions s"))return{...session,membership_role:role} as T;if(sql.includes("SELECT id,status FROM orders"))return{id:ORDER_ID,status:closed?"completed":"pending"} as T;if(sql.includes("SELECT id,name,phone FROM customers"))return(customerExists?{id:CUSTOMER_ID,name:"Sample",phone:"0771234567"}:null) as T;return null;},
 async all<T>(){return{success:true,results:[] as T[]};},async run(){return{success:true,meta:{changes:1}};}
 };}}},async batch(statements:unknown[]){return statements.map(()=>({success:true,meta:{changes:1}}));}} as unknown as D1Database;
 const app=new Hono();app.route("/api/v1",orders);return{app,env:{DB,JWT_SECRET:SECRET} as never,calls};
}
async function headers(role="owner"){const token=await signBizSuitToken({...claims,role},SECRET);return{Authorization:`Bearer ${token}`,"Content-Type":"application/json"};}
describe("order customer and bill details routes",()=>{
 it("rejects malformed customer data",async()=>{const{app,env,calls}=makeApp();const response=await app.request(`/api/v1/orders/${ORDER_ID}/customer`,{method:"PUT",headers:await headers(),body:JSON.stringify({customer_id:"bad"})},env);expect(response.status).toBe(400);expect(calls.some(x=>x.sql.startsWith("UPDATE orders"))).toBe(false);});
 it("rejects customer assignment for a closed order",async()=>{const{app,env}=makeApp("owner",true);const response=await app.request(`/api/v1/orders/${ORDER_ID}/customer`,{method:"PUT",headers:await headers(),body:JSON.stringify({customer_name:"Test"})},env);expect(response.status).toBe(409);});
 it("does not allow bill details outside the supported schema",async()=>{const{app,env}=makeApp();const response=await app.request(`/api/v1/orders/${ORDER_ID}/details`,{method:"PUT",headers:await headers(),body:JSON.stringify({total_amount:1})},env);expect(response.status).toBe(400);});
 it("requires order creation permission for customer changes",async()=>{const{app,env}=makeApp("cashier");const response=await app.request(`/api/v1/orders/${ORDER_ID}/customer`,{method:"PUT",headers:await headers("cashier"),body:JSON.stringify({customer_name:"Test"})},env);expect(response.status).toBe(403);});
});
