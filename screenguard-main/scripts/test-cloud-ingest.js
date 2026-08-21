const assert = require("assert");
const { selectReachableRtmpOutputs } = require("../packages/server-app/src/services/cloud-ingest.service");

async function main() {
  const source = [{
    type: "rtmp",
    enabled: true,
    url: "rtmp://203.0.113.10:443/live/main?ingestKey=test-secret"
  }];

  const primary = await selectReachableRtmpOutputs(source, {
    fallbackPorts: [11935],
    probe: async (_host, port) => port === 443
  });
  assert.equal(new URL(primary.outputs[0].url).port, "443");
  assert.equal(primary.selections[0].fallbackUsed, false);

  const fallback = await selectReachableRtmpOutputs(source, {
    fallbackPorts: [11935],
    probe: async (_host, port) => port === 11935
  });
  assert.equal(new URL(fallback.outputs[0].url).port, "11935");
  assert.equal(fallback.selections[0].fallbackUsed, true);

  const unreachable = await selectReachableRtmpOutputs(source, {
    fallbackPorts: [11935],
    probe: async () => false
  });
  assert.equal(new URL(unreachable.outputs[0].url).port, "443");
  assert.equal(unreachable.selections[0].reachable, false);
  console.log("cloud ingest fallback test passed");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
