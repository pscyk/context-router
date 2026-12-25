import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnRpc } from "../rpc.ts";

const fixture = `
const send=o=>console.log(JSON.stringify({jsonrpc:"2.0",...o}));
require('node:readline').createInterface({input:process.stdin}).on('line',l=>{
 const m=JSON.parse(l);
 if(m.method==="fail")send({id:m.id,error:{code:-32602,message:"parameter invalid"}});
 if(m.method==="echo")send({id:m.id,result:m.params});
 if(m.method==="ask")send({id:"s"+m.id,method:"confirm",params:{text:"approve"}});
 if(!m.method && m.result)send({id:Number(m.id.slice(1)),result:m.result});
 if(m.method==="stop") process.exit(0);
});
`;

test("bidirectional requests, cancellation, provider errors and shutdown", async (t) => {
	const client = spawnRpc(process.execPath, ["-e", fixture]);
	t.after(() => client.close());
	client.onRequest(async (method, p) => ({ method, text: p.text }));
	const a = new AbortController();
	const stalled = client.request("hang", {}, a.signal);
	a.abort();
	await assert.rejects(stalled, { name: "AbortError" });
	assert.deepEqual(await client.request("echo", { ok: true }), { ok: true });
	assert.deepEqual(await client.request("ask", {}), { method: "confirm", text: "approve" });
	await assert.rejects(client.request("fail", {}), { code: -32602 });
	const unfinished = client.request("hang", {});
	client.notify("stop", {});
	await assert.rejects(unfinished, /disconnected/);
	await client.closed;
	await client.close();
});
test("missing binaries fail promptly", async () => {
	const rpc = spawnRpc("/nonexistent/context-router-fixture", []);
	await assert.rejects(rpc.request("init", {}), /disconnected|closed/);
	await rpc.close();
});
