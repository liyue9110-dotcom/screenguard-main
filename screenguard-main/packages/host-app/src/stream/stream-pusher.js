const { spawn } = require("child_process");
const { generateHostToken } = require("./host-token");

function buildRtmpUrl({ serverHost, rtmpPort, channelId }) {
  const token = generateHostToken(channelId);
  return `rtmp://${serverHost}:${rtmpPort}/live/channel_${channelId}?token=${encodeURIComponent(token)}`;
}

class StreamPusher {
  constructor() {
    this.processes = new Map();
  }

  start(channelId, ffmpegArgs) {
    const child = spawn("ffmpeg", ffmpegArgs, { stdio: ["ignore", "pipe", "pipe"] });
    this.processes.set(String(channelId), child);
    return child;
  }

  stop(channelId) {
    const child = this.processes.get(String(channelId));
    if (!child) return false;
    child.kill("SIGTERM");
    this.processes.delete(String(channelId));
    return true;
  }

  stopAll() {
    for (const [channelId] of this.processes) {
      this.stop(channelId);
    }
  }
}

module.exports = {
  StreamPusher,
  buildRtmpUrl
};
