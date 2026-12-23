import {test} from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { generateKeyPairSync, sign } from "node:crypto";
import {createPortfolioConnectorRouter} from "../src/routes/portfolioConnector.js";

test("private connector authenticates before reads, prevents writes and strips sensitive fields", async () => {
  const {privateKey, publicKey}=generateKeyPairSync("rsa",{modulusLength:2048});
  const timestamp=Math.floor(Date.now()/1000);
  const auth=(method,path,ts=timestamp)=>"PortfolioSignature "+ts+"."+sign("sha256",Buffer.from(method+"\n"+path+"\n"+ts),privateKey).toString("base64url");
  let calls = 0;
  const app = express();
  app.use("/api/connector", createPortfolioConnectorRouter({publicKey,loadAnnual:async(year)=>({year,status:"incomplete",currency:"EUR",effective_return_pct:null,indicative:{effective_return_pct:9,assumptions:["synthetic"]},api_token:"secret"}),load:async()=>{ calls++; return [{symbol:"TEST",tags:[],api_url:"https://example.invalid/?secret=fake",api_token:"secret",quantity:2,purchase_lots:[{quantity:2,cost_price:10,api_token:"nested"}],valuation:{currency:"EUR",market_value:24,unrealized_pl:4,api_token:"nested"}}]; }}));
  const server = app.listen(0,"127.0.0.1");
  await new Promise(resolve=>server.once("listening",resolve));
  try {
    const url = `http://127.0.0.1:${server.address().port}/api/connector/snapshot`;
    assert.equal((await fetch(url)).status,401);
    assert.equal((await fetch(url,{headers:{Authorization:"PortfolioSignature wrong"}})).status,401);
    assert.equal((await fetch(url,{method:"POST",headers:{Authorization:auth("POST","/snapshot")}})).status,405);
    assert.equal((await fetch(url,{headers:{Authorization:auth("GET","/snapshot",timestamp-120)}})).status,401);
    assert.equal((await fetch(url,{headers:{Authorization:auth("GET","/annual/2026")}})).status,401);
    assert.equal(calls,0);
    const result = await fetch(url,{headers:{Authorization:auth("GET","/snapshot")}});
    assert.equal(result.status,200); assert.match(result.headers.get("cache-control"),/no-store/);
    const body = await result.json(); assert.equal(calls,1); assert.equal(body.positions[0].symbol,"TEST"); assert.equal(body.totals.market_value.known_value_eur,24); assert.equal(body.totals.open_cost.complete,false);
    assert.doesNotMatch(JSON.stringify(body),/api_token|api_url|example.invalid|nested/);
    const annual = await fetch(url.replace("snapshot","annual/2026"),{headers:{Authorization:auth("GET","/annual/2026")}});
    assert.equal(annual.status,200); const annualBody=await annual.json(); assert.equal(annualBody.indicative.effective_return_pct,9); assert.equal(annualBody.effective_return_pct,null); assert.doesNotMatch(JSON.stringify(annualBody),/api_token|secret/);
    assert.equal((await fetch(url.replace("snapshot","annual/2025"),{headers:{Authorization:auth("GET","/annual/2025")}})).status,400);
  } finally {server.closeAllConnections(); await new Promise(resolve=>server.close(resolve));}
});
