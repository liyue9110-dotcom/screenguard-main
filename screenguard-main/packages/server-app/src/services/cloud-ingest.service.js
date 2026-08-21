const net = require("net");

function normalizePort(value) {
  const port = Number.parseInt(String(value || ""), 10);
  return Number.isInteger(port) && port > 0 && port <= 65535 ? port : null;
}

function probeTcp(host, port, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    let settled = false;
    const finish = (reachable) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(reachable);
    };
    socket.setTimeout(Math.max(300, Number(timeoutMs || 1500)));
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
  });
}

function replaceUrlPort(urlValue, port) {
  const parsed = new URL(urlValue);
  parsed.port = String(port);
  return parsed.toString();
}

async function selectReachableRtmpOutputs(outputs, options = {}) {
  const input = Array.isArray(outputs) ? outputs : [];
  const fallbackPorts = Array.from(new Set(
    (Array.isArray(options.fallbackPorts) ? options.fallbackPorts : [])
      .map(normalizePort)
      .filter(Boolean)
  ));
  const timeoutMs = Math.max(300, Number(options.timeoutMs || 1500));
  const probe = typeof options.probe === "function" ? options.probe : probeTcp;
  const selections = [];

  const resolvedOutputs = await Promise.all(input.map(async (output) => {
    if (output?.enabled === false || output?.type !== "rtmp" || !output?.url) {
      return output;
    }
    let parsed;
    try {
      parsed = new URL(output.url);
    } catch (_error) {
      return output;
    }
    if (!["rtmp:", "rtmps:"].includes(parsed.protocol)) return output;

    const defaultPort = parsed.protocol === "rtmps:" ? 443 : 1935;
    const primaryPort = normalizePort(parsed.port) || defaultPort;
    const candidatePorts = Array.from(new Set([primaryPort, ...fallbackPorts]));
    const results = await Promise.all(candidatePorts.map(async (port) => ({
      port,
      reachable: await probe(parsed.hostname, port, timeoutMs)
    })));
    const chosen = results.find((item) => item.reachable) || results[0];
    selections.push({
      host: parsed.hostname,
      primaryPort,
      chosenPort: chosen.port,
      reachable: chosen.reachable,
      fallbackUsed: chosen.reachable && chosen.port !== primaryPort,
      testedPorts: results
    });
    if (!chosen.reachable || chosen.port === primaryPort) return { ...output };
    return { ...output, url: replaceUrlPort(output.url, chosen.port) };
  }));

  return { outputs: resolvedOutputs, selections };
}

module.exports = {
  normalizePort,
  probeTcp,
  replaceUrlPort,
  selectReachableRtmpOutputs
};
