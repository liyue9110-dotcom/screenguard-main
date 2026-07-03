const { test, expect } = require("@playwright/test");
const WebSocket = require("ws");
const { env } = require("./helpers/env");

function toWsUrl(base, pathname) {
  const url = new URL(pathname, base);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.toString();
}

function waitOpen(ws) {
  return new Promise((resolve, reject) => {
    ws.once("open", resolve);
    ws.once("error", reject);
    setTimeout(() => reject(new Error("WS open timeout")), 5000);
  });
}

function waitMessage(ws) {
  return new Promise((resolve, reject) => {
    ws.once("message", (data) => {
      try {
        resolve(JSON.parse(data.toString()));
      } catch (error) {
        reject(error);
      }
    });
    ws.once("error", reject);
    setTimeout(() => reject(new Error("WS message timeout")), 5000);
  });
}

test.describe("WebRTC 信令冒烟 @webrtc", () => {
  test("TC-B01 signaling websocket 可连接", async () => {
    const ws = new WebSocket(toWsUrl(env.apiBase, "/ws/signaling"));
    await waitOpen(ws);
    expect(ws.readyState).toBe(WebSocket.OPEN);
    ws.close();
  });

  test("TC-B02 注册后返回 register-ack", async () => {
    const ws = new WebSocket(toWsUrl(env.apiBase, "/ws/signaling"));
    await waitOpen(ws);
    ws.send(JSON.stringify({ type: "register", role: "client" }));
    const ack = await waitMessage(ws);
    expect(ack.type).toBe("register-ack");
    expect(ack.role).toBe("client");
    ws.close();
  });

  test("TC-B03 定向消息路由到目标角色", async () => {
    const wsServer = new WebSocket(toWsUrl(env.apiBase, "/ws/signaling"));
    const wsClient = new WebSocket(toWsUrl(env.apiBase, "/ws/signaling"));
    await Promise.all([waitOpen(wsServer), waitOpen(wsClient)]);
    wsServer.send(JSON.stringify({ type: "register", role: "server" }));
    wsClient.send(JSON.stringify({ type: "register", role: "client" }));
    await Promise.all([waitMessage(wsServer), waitMessage(wsClient)]);

    wsServer.send(JSON.stringify({ type: "call-request", to: "client", session_id: 99 }));
    const payload = await waitMessage(wsClient);
    expect(payload.type).toBe("call-request");
    expect(payload.session_id).toBe(99);
    expect(payload.from).toBe("server");
    wsServer.close();
    wsClient.close();
  });

  test("TC-B04 status websocket 可连接", async () => {
    const ws = new WebSocket(toWsUrl(env.apiBase, "/ws/status"));
    await waitOpen(ws);
    expect(ws.readyState).toBe(WebSocket.OPEN);
    ws.close();
  });

  test("TC-B05 呼叫终止消息可透传", async () => {
    const wsServer = new WebSocket(toWsUrl(env.apiBase, "/ws/signaling"));
    const wsClient = new WebSocket(toWsUrl(env.apiBase, "/ws/signaling"));
    await Promise.all([waitOpen(wsServer), waitOpen(wsClient)]);
    wsServer.send(JSON.stringify({ type: "register", role: "server" }));
    wsClient.send(JSON.stringify({ type: "register", role: "client" }));
    await Promise.all([waitMessage(wsServer), waitMessage(wsClient)]);

    wsClient.send(JSON.stringify({ type: "call-end", to: "server", session_id: 100 }));
    const payload = await waitMessage(wsServer);
    expect(payload.type).toBe("call-end");
    expect(payload.from).toBe("client");
    wsServer.close();
    wsClient.close();
  });
});
