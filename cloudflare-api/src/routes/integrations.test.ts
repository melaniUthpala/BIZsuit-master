import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import integrations from "./integrations";

const TENANT="11111111-1111-4111-8111-111111111111";
const SECRET="integration-secret-for-unit-tests";
const payload={external_order_id:"EXT-100",order_type:"DELIVERY",customer_name:"Test",items:[{sku:"SKU-1",quantity:2}],prepaid:false};
async function signed(body: string) {
  const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(SECRET),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  const sig=new Uint8Array(await crypto.subtle.sign("HMAC",key,new TextEncoder().encode(body)));
  return Array.from(sig,b=>b.toString(16).padStart(2,"0")).join("");
}
function app(channel: any = {enabled:1,webhook_secret:SECRET,price_adjust_pct:0,commission_pct:0,auto_accept:0}, productPrice=100) {
  const DB={
    prepare(sql:string){return {bind(...values:unknown[]){return {
      async first<T>() {
        if(sql.includes("FROM sales_channels")) return channel as T;
        if(sql.includes("FROM orders WHERE tenant_id=? AND channel=?")) return null;
        if(sql.includes("FROM locations")) return {id:"22222222-2222-4222-8222-222222222222"} as T;
        if(sql.includes("RETURNING value")) return {value:1} as T;
        if(sql.includes("FROM products") && sql.includes("sku")) return {id:"33333333-3333-4333-8333-333333333333",name:"Test product",base_price:productPrice,channel_prices:null,print_to_kitchen:0,is_active:1} as T;
        return null;
      },
      async all<T>() {return {success:true,results:[] as T[]};},
      async run(){return {success:true,meta:{changes:1}};}
    };}}},
    async batch(statements:unknown[]){return statements.map(()=>({success:true,meta:{changes:1}}));}
  } as unknown as D1Database;
  const values=new Map<string,string>();
  const CACHE={async get(key:string){return values.get(key)||null;},async put(key:string,value:string){values.set(key,value);}} as unknown as KVNamespace;
  const a=new Hono();a.route("/api/v1",integrations);return {a,env:{DB,CACHE} as never};
}
describe("signed aggregator webhook",()=>{
  it("rejects requests without a valid HMAC before reading order data",async()=>{
    const {a,env}=app();
    const res=await a.request("/api/v1/integrations/SWIGGY/orders/"+TENANT,{method:"POST",body:JSON.stringify(payload)},env);
    expect(res.status).toBe(401);
  });
  it("rejects unknown channels",async()=>{
    const {a,env}=app();
    const res=await a.request("/api/v1/integrations/UNKNOWN/orders/"+TENANT,{method:"POST",body:"{}"},env);
    expect(res.status).toBe(404);
  });
  it("rejects prepaid orders until settlement parity exists",async()=>{
    const {a,env}=app();
    const body=JSON.stringify({...payload,prepaid:true});
    const res=await a.request("/api/v1/integrations/SWIGGY/orders/"+TENANT,{method:"POST",headers:{"X-BIZsuit-Signature":await signed(body)},body},env);
    expect(res.status).toBe(422);
  });
  it("rejects a malformed prepaid flag instead of treating it as unpaid",async()=>{
    const {a,env}=app();
    const body=JSON.stringify({...payload,prepaid:"false"});
    const res=await a.request("/api/v1/integrations/SWIGGY/orders/"+TENANT,{method:"POST",headers:{"X-BIZsuit-Signature":await signed(body)},body},env);
    expect(res.status).toBe(422);
  });
  it("accepts a valid signed unpaid order and persists the external ID",async()=>{
    const {a,env}=app();
    const body=JSON.stringify(payload);
    const res=await a.request("/api/v1/integrations/SWIGGY/orders/"+TENANT,{method:"POST",headers:{"X-BIZsuit-Signature":await signed(body)},body},env);
    expect(res.status).toBe(201);
    const json=await res.json() as any;
    expect(json).toMatchObject({success:true,created:true,status:"placed",payment_status:"unpaid",total_amount:200});
  });
  it("rounds channel markups to whole rupees like the FastAPI channel pricing service",async()=>{
    const {a,env}=app({enabled:1,webhook_secret:SECRET,price_adjust_pct:8,commission_pct:0,auto_accept:0},249);
    const body=JSON.stringify(payload);
    const res=await a.request("/api/v1/integrations/SWIGGY/orders/"+TENANT,{method:"POST",headers:{"X-BIZsuit-Signature":await signed(body)},body},env);
    expect(res.status).toBe(201);
    const json=await res.json() as any;
    // Rs.249 + 8% is Rs.268.92, rounded half-up to Rs.269 per unit.
    expect(json.total_amount).toBe(538);
  });
  it("creates a tenant customer when a new customer phone is supplied",async()=>{
    const {a,env}=app();
    const body=JSON.stringify({...payload,customer_phone:"+94771234567"});
    const res=await a.request("/api/v1/integrations/SWIGGY/orders/"+TENANT,{method:"POST",headers:{"X-BIZsuit-Signature":await signed(body)},body},env);
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({success:true,created:true,payment_status:"unpaid"});
  });
});
